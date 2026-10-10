import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { main } from "@/src/cli/cli.ts";
import { resolveApiConfig } from "@/src/config/api-config.ts";
import { type ReviewOptions, runReview } from "@/src/index.ts";
import { createReviewRequest } from "@/src/review/client.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { collectReviewInput } from "@/src/review/source.ts";
import { createCliRunner } from "@/test/cli-test-helpers.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const TYPESAFE_KEY = "provider-selection-typesafe-fixture-key";
const CLOUDFLARE_TOKEN = "provider-selection-cloudflare-fixture-token";

const runCli = createCliRunner({
    environment: { PATH: process.env["PATH"] ?? "" },
    executable: process.execPath,
    projectRoot: PROJECT_ROOT,
});

const successfulResponse = (request: RecordedRequest, probability = 0.1) => {
    const body = requestBody(request);
    if (typeof body.model !== "string")
        throw new Error("Expected the pinned request model.");
    const answers = Object.fromEntries(
        Object.keys(body.questions).map((id) => [
            id,
            { type: "noul", noul: probability },
        ]),
    );
    const result = {
        model: body.model,
        answers,
        usage: { input_tokens: 7, output_tokens: 3 },
    };
    return request.url.includes("/ai/run/")
        ? Response.json({ success: true, errors: [], messages: [], result })
        : Response.json(result);
};

const cloudflareBodyLimitResponse = () => Response.json({}, { status: 413 });

type RecordedRequest = {
    url: string;
    authorization: string | null;
    body: string;
};

const requestBody = (request: RecordedRequest) => JSON.parse(request.body);

const missingCloudflareAnswerResponse = (request: RecordedRequest) => {
    const body = requestBody(request);
    const questionIds = Object.keys(body.questions);
    return Response.json({
        success: true,
        errors: [],
        messages: [],
        result: {
            model: body.model,
            answers: Object.fromEntries(
                questionIds
                    .slice(0, -1)
                    .map((id) => [id, { type: "noul", noul: 0.1 }]),
            ),
            usage: { input_tokens: 1, output_tokens: 0 },
        },
    });
};

const captureHttp = (
    responseFor: (
        index: number,
        request: RecordedRequest,
    ) => Response | Promise<Response> = (_index, request) =>
        successfulResponse(request),
    onRequest?: () => void,
) => {
    const requests: RecordedRequest[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
            async (
                input: Parameters<typeof globalThis.fetch>[0],
                init?: RequestInit,
            ) => {
                const request = {
                    url: String(input),
                    authorization: new Headers(init?.headers).get(
                        "authorization",
                    ),
                    body: String(init?.body),
                };
                requests.push(request);
                onRequest?.();
                return responseFor(requests.length - 1, request);
            },
            { preconnect: globalThis.fetch.preconnect },
        ),
    );

    return { requests, restore: () => fetch.mockRestore() };
};

const captureConsoleMessages = (
    channel: "log" | "warn" | "error",
    events?: string[],
) => {
    const messages: string[] = [];
    const output = spyOn(console, channel).mockImplementation((message) => {
        messages.push(String(message));
        events?.push(channel === "warn" ? "warning" : channel);
    });

    return { messages, restore: () => output.mockRestore() };
};

const captureWarnings = (events?: string[]) =>
    captureConsoleMessages("warn", events);

const expectCloudflareRequests = (
    requests: readonly RecordedRequest[],
    model: "clef" | "clef-flash",
    expectedCount: number,
) => {
    expect(requests).toHaveLength(expectedCount);
    for (const request of requests) {
        expect(request.url).toBe(
            `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/@cf/cloudflare/${model}`,
        );
        expect(request.authorization).toBe(`Bearer ${CLOUDFLARE_TOKEN}`);
        const body = requestBody(request);
        expect(body.model).toBe(model);
        expect(typeof body.state).toBe("object");
        expect(body.state).not.toBeNull();
        const questionIds = Object.keys(body.questions);
        expect(questionIds.length).toBeGreaterThan(0);
        expect(questionIds.length).toBeLessThanOrEqual(64);
        expect(questionIds).toEqual(questionIds.map((_, index) => `q${index}`));
    }
};

const expectCertificateRequestHashes = (certificate: MeceCertificate) => {
    for (const request of certificate.requests) {
        expect(request.requestHash).toMatch(/^[a-f0-9]{64}$/u);
        expect(request.plannedRequestHash).toMatch(/^[a-f0-9]{64}$/u);
        expect(request.stateHash).toMatch(/^[a-f0-9]{64}$/u);
        expect(request.questionSetHash).toMatch(/^[a-f0-9]{64}$/u);
        const evaluations = certificate.evaluations.filter(
            ({ requestId }) => requestId === request.id,
        );
        expect(evaluations).toHaveLength(request.obligationIds.length);
        expect(
            evaluations.every(
                ({ questionState, evidence }) =>
                    questionState === "answered" &&
                    evidence.hashes.request === request.requestHash,
            ),
        ).toBe(true);
    }
};

const prepareReviewSource = (cwd: string, source: ReviewOptions["source"]) => {
    if (source === "project") {
        mkdirSync(join(cwd, "src", "app"), { recursive: true });
        mkdirSync(join(cwd, "src", "server"), { recursive: true });
        mkdirSync(join(cwd, "tools"), { recursive: true });
        writeFileSync(
            join(cwd, "src", "app", "page.ts"),
            "export const page = true;\n",
        );
        writeFileSync(
            join(cwd, "src", "server", "index.ts"),
            "export const server = true;\n",
        );
        writeFileSync(
            join(cwd, "tools", "check.ts"),
            "export const check = true;\n",
        );
        return;
    }

    writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
    if (source === "staged") {
        runGit(cwd, ["add", "tracked.ts"]);
    }
};

const runReviewInTemporaryRepository = (
    source: ReviewOptions["source"],
    connectionOptions: Pick<
        ReviewOptions,
        | "apiKey"
        | "apiKeyEnvironmentVariable"
        | "apiUrl"
        | "provider"
        | "experimentalOptIn"
    > = {},
    details?: ReviewOptions["details"],
) =>
    withTemporaryRepository((cwd) => {
        prepareReviewSource(cwd, source);
        return runReview({
            cwd,
            source,
            ...connectionOptions,
            ...(details === undefined ? {} : { details }),
        });
    });

const cloudflareProviderFor = (model: "clef" | "clef-flash") =>
    ({
        name: "cloudflare",
        accountId: ACCOUNT_ID,
        apiToken: CLOUDFLARE_TOKEN,
        model,
    }) satisfies NonNullable<ReviewOptions["provider"]>;
const cloudflareProvider = cloudflareProviderFor("clef-flash");
const PROJECT_FIXTURE_PATHS = [
    "src/app/page.ts",
    "src/server/index.ts",
    "tools/check.ts",
    "tracked.ts",
] as const;

const collectTemporaryReviewInput = (source: ReviewOptions["source"]) =>
    withTemporaryRepository((cwd) => {
        prepareReviewSource(cwd, source);
        return collectReviewInput(cwd, source);
    });

const runWithCapturedCertificates = async (
    input: ReturnType<typeof collectTemporaryReviewInput>,
    responseFor: (index: number, request: RecordedRequest) => Response = (
        _index,
        request,
    ) => successfulResponse(request),
) => {
    const certificates: Array<readonly MeceCertificate[]> = [];
    const http = captureHttp(responseFor);
    const output = captureConsoleMessages("log");
    try {
        const outcome = await runReviewRequest(
            {
                input,
                provider: cloudflareProvider,
                experimentalOptIn: true,
            },
            (bundle) => certificates.push(bundle),
        );
        return { outcome, certificates, requests: http.requests };
    } finally {
        output.restore();
        http.restore();
    }
};

test("environment selects TypeSafe by default and Cloudflare only when named", () => {
    expect(
        resolveApiConfig({
            TYPESAFE_API_KEY: ` ${TYPESAFE_KEY} `,
            CLOUDFLARE_ACCOUNT_ID: "not-a-cloudflare-account-id",
            CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
            NOULINT_CLOUDFLARE_MODEL: "unselected-model-is-ignored",
        }),
    ).toEqual({
        apiKey: TYPESAFE_KEY,
        apiKeyEnvironmentVariable: "TYPESAFE_API_KEY",
        apiUrl: "https://api.typesafe.ai",
    });

    expect(
        resolveApiConfig({
            NOULINT_PROVIDER: "cloudflare",
            TYPESAFE_API_KEY: TYPESAFE_KEY,
            CLOUDFLARE_ACCOUNT_ID: ` ${ACCOUNT_ID} `,
            CLOUDFLARE_API_TOKEN: ` ${CLOUDFLARE_TOKEN} `,
        }),
    ).toEqual({
        apiKey: undefined,
        provider: {
            name: "cloudflare",
            accountId: ACCOUNT_ID,
            apiToken: CLOUDFLARE_TOKEN,
            model: "clef",
        },
    });

    expect(
        resolveApiConfig({
            NOULINT_PROVIDER: "cloudflare",
            CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
            CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
            NOULINT_CLOUDFLARE_MODEL: "clef-flash",
        }).provider,
    ).toEqual({
        name: "cloudflare",
        accountId: ACCOUNT_ID,
        apiToken: CLOUDFLARE_TOKEN,
        model: "clef-flash",
    });
});

test("CLI sanitizes invalid Cloudflare model and account values", () => {
    const secret = "cloudflare-invalid-config-fixture-secret";
    const invalidConfigurations = [
        {
            environment: {
                NOULINT_PROVIDER: "cloudflare",
                CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                CLOUDFLARE_API_TOKEN: secret,
                NOULINT_CLOUDFLARE_MODEL: `invalid-${secret}`,
            },
            message:
                "Invalid NOULINT_CLOUDFLARE_MODEL. Use clef or clef-flash.",
        },
        {
            environment: {
                NOULINT_PROVIDER: "cloudflare",
                CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                CLOUDFLARE_API_TOKEN: secret,
                NOULINT_CLOUDFLARE_MODEL: "",
            },
            message:
                "Invalid NOULINT_CLOUDFLARE_MODEL. Use clef or clef-flash.",
        },
        {
            environment: {
                NOULINT_PROVIDER: "cloudflare",
                CLOUDFLARE_ACCOUNT_ID: `malformed-${secret}`,
                CLOUDFLARE_API_TOKEN: secret,
            },
            message:
                "Invalid CLOUDFLARE_ACCOUNT_ID. Use the 32-character hexadecimal account ID.",
        },
    ];

    for (const { environment, message } of invalidConfigurations) {
        const result = runCli([], { environment });

        expect(result.status).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr.trim()).toBe(`noulint: ${message}`);
        expect(result.stderr).not.toContain(secret);
    }
});

test("public TypeSafe and legacy options send complete reviews to their configured URLs", async () => {
    const http = captureHttp((index, request) =>
        successfulResponse(request, index === 1 ? 0.95 : 0.1),
    );
    const cases = [
        {
            connectionOptions: {
                provider: {
                    name: "typesafe",
                    apiKey: "explicit-typesafe-fixture-key",
                    apiUrl: "https://explicit-proxy.example/review/",
                },
            },
            url: "https://explicit-proxy.example/review/v1/systemone",
            authorization: "Bearer explicit-typesafe-fixture-key",
        },
        {
            connectionOptions: {
                apiKey: "legacy-typesafe-fixture-key",
                apiUrl: "https://legacy-proxy.example/review",
            },
            url: "https://legacy-proxy.example/review/v1/systemone",
            authorization: "Bearer legacy-typesafe-fixture-key",
        },
    ] satisfies Array<{
        connectionOptions: Pick<
            ReviewOptions,
            "apiKey" | "apiUrl" | "provider"
        >;
        url: string;
        authorization: string;
    }>;

    try {
        const outcomes = [];
        for (const { connectionOptions } of cases) {
            outcomes.push(
                await runReviewInTemporaryRepository("diff", connectionOptions),
            );
        }

        expect(outcomes).toEqual([
            { status: "PASS", exitCode: 0 },
            { status: "BLOCK", exitCode: 1 },
        ]);
        expect(http.requests).toHaveLength(2);
        expect(
            http.requests.map(({ url, authorization }) => ({
                url,
                authorization,
            })),
        ).toEqual(
            cases.map(({ url, authorization }) => ({ url, authorization })),
        );
        expect(http.requests.map(({ body }) => JSON.parse(body).model)).toEqual(
            ["jev-1.13.0", "jev-1.13.0"],
        );
    } finally {
        http.restore();
    }
});

test("public provider options reject each legacy connection field when combined", async () => {
    const http = captureHttp();
    const nestedKey = "nested-provider-conflict-fixture-key";
    const provider = {
        name: "typesafe",
        apiKey: nestedKey,
        apiUrl: "https://nested-proxy.example/review",
    } satisfies NonNullable<ReviewOptions["provider"]>;
    const legacyOptions = [
        { apiKey: "legacy-provider-conflict-key" },
        { apiUrl: "https://legacy-proxy.example/review" },
        { apiKeyEnvironmentVariable: "NOULINT_API_KEY" },
    ] satisfies Array<
        Pick<ReviewOptions, "apiKey" | "apiKeyEnvironmentVariable" | "apiUrl">
    >;

    try {
        for (const legacy of legacyOptions) {
            const outcome = await runReviewInTemporaryRepository("diff", {
                provider,
                ...legacy,
            });

            expect(outcome).toEqual({
                status: "ERROR",
                exitCode: 2,
                message:
                    "Do not combine provider options with legacy apiKey, apiUrl, or apiKeyEnvironmentVariable.",
            });
            expect(JSON.stringify(outcome)).not.toContain(nestedKey);
            expect(JSON.stringify(outcome)).not.toContain(
                "legacy-provider-conflict-key",
            );
        }

        expect(http.requests).toHaveLength(0);
    } finally {
        http.restore();
    }
});

test("CLI defaults to TypeSafe despite unselected Cloudflare credentials", async () => {
    const http = captureHttp();
    const environment = {
        TYPESAFE_API_KEY: TYPESAFE_KEY,
        CLOUDFLARE_ACCOUNT_ID: "invalid-unselected-account-id",
        CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
        NOULINT_CLOUDFLARE_MODEL: "invalid-unselected-model",
    };

    try {
        const outcome = await withTemporaryRepository((cwd) => {
            prepareReviewSource(cwd, "staged");
            return main(
                ["--staged", "--cwd", cwd],
                PROJECT_ROOT,
                undefined,
                environment,
            );
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(
            http.requests.map(({ url, authorization }) => ({
                url,
                authorization,
            })),
        ).toEqual([
            {
                url: "https://api.typesafe.ai/v1/systemone",
                authorization: `Bearer ${TYPESAFE_KEY}`,
            },
        ]);
    } finally {
        http.restore();
    }
});

test("selected TypeSafe without a key ignores Cloudflare credentials and library environment", async () => {
    const http = captureHttp();
    const previousApiKey = process.env["TYPESAFE_API_KEY"];
    const previousProvider = process.env["NOULINT_PROVIDER"];
    const missingKey = {
        status: "ERROR",
        exitCode: 2,
        message:
            "Missing TYPESAFE_API_KEY. Set it in the environment before a review is required.",
    } as const;

    try {
        const cliOutcome = await withTemporaryRepository((cwd) => {
            prepareReviewSource(cwd, "staged");
            return main(["--staged", "--cwd", cwd], PROJECT_ROOT, undefined, {
                NOULINT_PROVIDER: "typesafe",
                CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
            });
        });
        process.env["TYPESAFE_API_KEY"] = TYPESAFE_KEY;
        process.env["NOULINT_PROVIDER"] = "cloudflare";
        const libraryOutcome = await runReviewInTemporaryRepository("staged");

        expect(cliOutcome).toEqual(missingKey);
        expect(libraryOutcome).toEqual(missingKey);
        expect(http.requests).toHaveLength(0);
    } finally {
        if (previousApiKey === undefined)
            delete process.env["TYPESAFE_API_KEY"];
        else process.env["TYPESAFE_API_KEY"] = previousApiKey;
        if (previousProvider === undefined)
            delete process.env["NOULINT_PROVIDER"];
        else process.env["NOULINT_PROVIDER"] = previousProvider;
        http.restore();
    }
});

test("selected Cloudflare does not fall back to an available TypeSafe key", async () => {
    const http = captureHttp();
    const typesafeKey = "must-not-be-used-as-cloudflare-credentials";

    try {
        const outcome = await withTemporaryRepository((cwd) => {
            prepareReviewSource(cwd, "staged");
            return main(["--staged", "--cwd", cwd], PROJECT_ROOT, undefined, {
                NOULINT_PROVIDER: "cloudflare",
                CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
                TYPESAFE_API_KEY: typesafeKey,
            });
        });

        expect(outcome).toEqual({
            status: "ERROR",
            exitCode: 2,
            message:
                "Missing CLOUDFLARE_ACCOUNT_ID. Set it before a review is required.",
        });
        expect(http.requests).toHaveLength(0);
        expect(JSON.stringify(outcome)).not.toContain(typesafeKey);
        expect(JSON.stringify(outcome)).not.toContain(CLOUDFLARE_TOKEN);
    } finally {
        http.restore();
    }
});

test("selected Cloudflare reports a missing token when its account ID is valid", async () => {
    const http = captureHttp();

    try {
        const outcome = await withTemporaryRepository((cwd) => {
            prepareReviewSource(cwd, "staged");
            return main(["--staged", "--cwd", cwd], PROJECT_ROOT, undefined, {
                NOULINT_PROVIDER: "cloudflare",
                CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                TYPESAFE_API_KEY: TYPESAFE_KEY,
            });
        });

        expect(outcome).toEqual({
            status: "ERROR",
            exitCode: 2,
            message:
                "Missing CLOUDFLARE_API_TOKEN. Set it before a review is required.",
        });
        expect(JSON.stringify(outcome)).not.toContain(TYPESAFE_KEY);
        expect(http.requests).toHaveLength(0);
    } finally {
        http.restore();
    }
});

test("an empty diff succeeds with Cloudflare selected and no credentials, warning, or HTTP", async () => {
    const http = captureHttp();
    const warnings = captureWarnings();

    try {
        const outcome = await withTemporaryRepository((cwd) =>
            runReview({
                cwd,
                source: "diff",
                provider: { name: "cloudflare" },
            }),
        );

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(http.requests).toHaveLength(0);
        expect(warnings.messages).toEqual([]);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("Cloudflare no-reviewable projects and ignored-only diffs pass without credentials, warnings, or HTTP", async () => {
    const http = captureHttp();
    const warnings = captureWarnings();

    try {
        const project = withTemporaryRepository((cwd) => {
            runGit(cwd, ["rm", "tracked.ts"]);
            writeFileSync(join(cwd, "credentials.json"), '{"fixture":true}\n');
            const input = collectReviewInput(cwd, "project");
            return {
                changedPaths: input.changedPaths,
                reviewablePaths: input.reviewablePaths,
                outcome: runReview({
                    cwd,
                    source: "project",
                    provider: { name: "cloudflare" },
                }),
            };
        });
        const ignoredDiff = withTemporaryRepository((cwd) => {
            writeFileSync(join(cwd, ".gitignore"), "tracked.ts\n");
            prepareReviewSource(cwd, "diff");
            const input = collectReviewInput(cwd, "diff");
            return {
                changedPaths: input.changedPaths,
                outcome: runReview({
                    cwd,
                    source: "diff",
                    provider: { name: "cloudflare" },
                }),
            };
        });

        expect(project.changedPaths).toEqual(["credentials.json"]);
        expect(project.reviewablePaths).toEqual([]);
        expect(await project.outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(ignoredDiff.changedPaths).toEqual([]);
        expect(await ignoredDiff.outcome).toEqual({
            status: "PASS",
            exitCode: 0,
        });
        expect(http.requests).toHaveLength(0);
        expect(warnings.messages).toEqual([
            "SKIP source context for sensitive path: credentials.json",
        ]);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("CLI requires experimental opt-in for Cloudflare and accepts its explicit flag", async () => {
    const events: string[] = [];
    const warnings = captureWarnings(events);
    const http = captureHttp(
        (_index, request) => successfulResponse(request),
        () => events.push("http"),
    );
    const environment = {
        NOULINT_PROVIDER: "cloudflare",
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
        NOULINT_CLOUDFLARE_MODEL: "clef-flash",
    };

    try {
        const withoutOptIn = await withTemporaryRepository((cwd) => {
            prepareReviewSource(cwd, "staged");
            return main(
                ["--staged", "--cwd", cwd],
                PROJECT_ROOT,
                undefined,
                environment,
            );
        });
        if (withoutOptIn.status !== "ERROR")
            throw new Error("Expected Cloudflare opt-in to be required.");
        expect(withoutOptIn.exitCode).toBe(2);
        expect(withoutOptIn.message).toContain("Audit incomplete");
        expect(http.requests).toHaveLength(0);

        const outcome = await withTemporaryRepository((cwd) => {
            prepareReviewSource(cwd, "staged");
            return main(
                ["--experimental-provider", "--staged", "--cwd", cwd],
                PROJECT_ROOT,
                undefined,
                environment,
            );
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(warnings.messages).toEqual([]);
        expect(events).toEqual(["http"]);
        expectCloudflareRequests(http.requests, "clef-flash", 1);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("runReview opts into Cloudflare explicitly and makes one canonical request", async () => {
    const events: string[] = [];
    const warnings = captureWarnings(events);
    const http = captureHttp(
        (_index, request) => successfulResponse(request),
        () => events.push("http"),
    );

    try {
        const outcome = await runReviewInTemporaryRepository("diff", {
            provider: cloudflareProviderFor("clef"),
            experimentalOptIn: true,
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(warnings.messages).toEqual([]);
        expect(events).toEqual(["http"]);
        expectCloudflareRequests(http.requests, "clef", 1);
    } finally {
        warnings.restore();
        http.restore();
    }
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} fails closed on a partial Cloudflare answer set`, async () => {
        const http = captureHttp((_index, request) =>
            missingCloudflareAnswerResponse(request),
        );
        const warnings = captureWarnings();

        try {
            const outcome = await runReviewInTemporaryRepository("diff", {
                provider: cloudflareProviderFor(model),
                experimentalOptIn: true,
            });

            expect(outcome.status).toBe("ERROR");
            expect(outcome.exitCode).toBe(2);
            expect(JSON.stringify(outcome)).not.toContain(CLOUDFLARE_TOKEN);
            expectCloudflareRequests(http.requests, model, 1);
            expect(warnings.messages).toEqual([]);
        } finally {
            warnings.restore();
            http.restore();
        }
    });
}

test("canonical Cloudflare certificate binds full context, hashes, usage, and readiness", async () => {
    const input = collectTemporaryReviewInput("project");
    const questionId = "F01_SHARED_MUTABLE_STATE:src/app/page.ts#L1";
    const question = {
        type: "noul",
        instructions: "Evaluate only the named detail candidate.",
    } as const;
    const http = captureHttp();
    const request = createReviewRequest({
        provider: cloudflareProvider,
        experimentalOptIn: true,
    });

    try {
        const result = await request(
            input,
            { partitioned: false },
            {
                questionOverride: { [questionId]: question },
                detailFocusPolicy: "Evaluate only the named detail candidate.",
            },
        );
        const certificate = result.certificate;
        const recordedRequest = http.requests[0];
        if (certificate === undefined || recordedRequest === undefined) {
            throw new Error(
                "Expected a completed request and MECE certificate.",
            );
        }

        expect(result.model).toBe("clef-flash");
        expect(result).not.toHaveProperty("requestEvidence");
        expectCloudflareRequests(http.requests, "clef-flash", 1);
        expect(requestBody(recordedRequest).state).toMatchObject({
            review_source: "project",
            review_paths: [...PROJECT_FIXTURE_PATHS],
            project_source: input.sourceContext.map(
                ({ path, content, truncated }) => ({
                    path,
                    content,
                    truncated,
                }),
            ),
        });
        expect(requestBody(recordedRequest).questions).toEqual({
            q0: question,
        });
        expect(
            certificate.evaluations.map(
                ({ questionId: evaluatedId }) => evaluatedId,
            ),
        ).toEqual([questionId]);
        expect(certificate.requests).toHaveLength(1);
        expect(certificate.integrity.status).toBe("verified");
        expect(certificate.conformance).toEqual({
            provider: { mode: "diagnostic-only", inputCoverage: "not-proven" },
            localSourceByteCoverage: "complete",
            localRequestHashBinding: "verified",
        });
        expect(certificate.readiness).toMatchObject({
            eligibility: "experimental-opt-in",
            validation: "pending-evidence",
            status: "experimental-opt-in",
        });
        expect(certificate.usage.attempts).toEqual([
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "succeeded",
                httpStatus: 200,
                usage: { unit: "tokens", input: 7, output: 3 },
            },
        ]);
        expect(certificate.usage.summary).toMatchObject({
            evaluationAttempts: 1,
            conformanceAttempts: 0,
            retryAttempts: 0,
            failedAttempts: 0,
            totalsByUnit: { tokens: { input: 7, output: 3 } },
            totalsByPhase: {
                evaluation: { tokens: { input: 7, output: 3 } },
                conformance: {},
            },
            retryUsageByUnit: {},
            failedUsageByUnit: {},
        });
        expectCertificateRequestHashes(certificate);

        await expect(request(input, { partitioned: true })).rejects.toThrow(
            "Audit scope cannot be narrowed by implicit project partitioning.",
        );
        expect(http.requests).toHaveLength(1);
    } finally {
        http.restore();
    }
});

test("nonempty Cloudflare sources use one canonical request with and without details", async () => {
    const http = captureHttp();
    const warnings = captureWarnings();

    try {
        for (const source of [
            "diff",
            "project",
            "staged",
            "working-tree",
        ] as const) {
            for (const details of [undefined, "all"] as const) {
                const outcome = await runReviewInTemporaryRepository(
                    source,
                    { provider: cloudflareProvider, experimentalOptIn: true },
                    details,
                );

                expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
            }
        }

        expectCloudflareRequests(http.requests, "clef-flash", 8);
        expect(warnings.messages).toEqual([]);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("Cloudflare fails closed without explicit experimental opt-in and sends no request", async () => {
    const http = captureHttp();

    try {
        const outcome = await runReviewInTemporaryRepository("diff", {
            provider: cloudflareProvider,
        });

        if (outcome.status !== "ERROR")
            throw new Error("Expected Cloudflare opt-in to be required.");
        expect(outcome.exitCode).toBe(2);
        expect(outcome.message).toContain("Audit incomplete");
        expect(http.requests).toHaveLength(0);
    } finally {
        http.restore();
    }
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} fails closed on HTTP 413 without partitioning the whole project`, async () => {
        const input = collectTemporaryReviewInput("project");
        const http = captureHttp(() => cloudflareBodyLimitResponse());
        const request = createReviewRequest({
            provider: cloudflareProviderFor(model),
            experimentalOptIn: true,
        });

        try {
            await expect(
                request(input, { partitioned: false }),
            ).rejects.toThrow("Audit incomplete");
            expectCloudflareRequests(http.requests, model, 1);
            const recordedRequest = http.requests[0];
            if (recordedRequest === undefined)
                throw new Error("Expected the initial project request.");
            expect(requestBody(recordedRequest).state).toMatchObject({
                review_source: "project",
                review_paths: [...PROJECT_FIXTURE_PATHS],
                project_source: input.sourceContext.map(
                    ({ path, content, truncated }) => ({
                        path,
                        content,
                        truncated,
                    }),
                ),
            });
        } finally {
            http.restore();
        }
    });
}

test("65 question obligations are completely covered by the canonical 64-question batches", async () => {
    const input = collectTemporaryReviewInput("project");
    const questionIds = Array.from(
        { length: 65 },
        (_, index) => `detail-question-${index}`,
    );
    const questionOverride = Object.fromEntries(
        questionIds.map((id, index) => [
            id,
            {
                type: "noul" as const,
                instructions: `Evaluate detail candidate ${index}.`,
            },
        ]),
    );

    for (const model of ["clef", "clef-flash"] as const) {
        const http = captureHttp();
        const request = createReviewRequest({
            provider: cloudflareProviderFor(model),
            experimentalOptIn: true,
        });

        try {
            const result = await request(
                input,
                { partitioned: false },
                {
                    questionOverride,
                    detailFocusPolicy:
                        "Evaluate only each selected detail candidate.",
                },
            );
            const certificate = result.certificate;
            if (certificate === undefined)
                throw new Error("Expected the completed MECE certificate.");

            expect(result.answers).toEqual(
                Object.fromEntries(
                    questionIds.map((id) => [id, { noul: 0.1 }]),
                ),
            );
            expect(certificate.planned).toHaveLength(65);
            expect(certificate.evaluated).toEqual([...certificate.planned]);
            expect(certificate.aggregated).toEqual([...certificate.planned]);
            expect(
                certificate.requests
                    .map(({ obligationIds }) => obligationIds.length)
                    .toSorted(),
            ).toEqual([1, 64]);
            expect(
                certificate.requests
                    .flatMap(({ obligationIds }) => obligationIds)
                    .toSorted(),
            ).toEqual([...certificate.planned]);
            expect(certificate.usage.summary).toMatchObject({
                evaluationAttempts: 2,
                conformanceAttempts: 0,
                totalsByUnit: { tokens: { input: 14, output: 6 } },
            });
            expectCloudflareRequests(http.requests, model, 2);
            expect(
                http.requests
                    .map(
                        (request) =>
                            Object.keys(requestBody(request).questions).length,
                    )
                    .toSorted(),
            ).toEqual([1, 64]);
            expectCertificateRequestHashes(certificate);
        } finally {
            http.restore();
        }
    }
});

test("runReviewRequest calls the certificate callback once with an array on success", async () => {
    const input = collectTemporaryReviewInput("diff");
    const { outcome, certificates, requests } =
        await runWithCapturedCertificates(input);

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(certificates).toHaveLength(1);
    const bundle = certificates[0];
    if (bundle === undefined)
        throw new Error("Expected the published certificate array.");
    expect(bundle).toHaveLength(1);
    const certificate = bundle[0];
    if (certificate === undefined)
        throw new Error("Expected one certificate in the callback array.");
    expect(certificate.integrity.status).toBe("verified");
    expectCertificateRequestHashes(certificate);
    expectCloudflareRequests(requests, "clef-flash", 1);
});

test("runReviewRequest does not call the certificate callback after evaluation failure", async () => {
    const input = collectTemporaryReviewInput("diff");
    const { outcome, certificates, requests } =
        await runWithCapturedCertificates(input, (_index, request) =>
            missingCloudflareAnswerResponse(request),
        );

    expect(outcome.status).toBe("ERROR");
    expect(outcome.exitCode).toBe(2);
    expect(certificates).toEqual([]);
    expectCloudflareRequests(requests, "clef-flash", 1);
});

test("Cloudflare detail request preserves its canonical question ID and full object context", async () => {
    const input = collectTemporaryReviewInput("project");
    const questionId = "F01_SHARED_MUTABLE_STATE:src/app/page.ts#L1";
    const question = {
        type: "noul",
        instructions: "Evaluate only the named detail candidate.",
    } as const;
    const http = captureHttp();
    const request = createReviewRequest({
        provider: cloudflareProvider,
        experimentalOptIn: true,
    });

    try {
        const result = await request(
            input,
            { partitioned: false },
            {
                questionOverride: { [questionId]: question },
                detailFocusPolicy: "Evaluate only the named detail candidate.",
            },
        );
        const certificate = result.certificate;
        const recordedRequest = http.requests[0];
        if (certificate === undefined || recordedRequest === undefined) {
            throw new Error(
                "Expected a completed detail request and certificate.",
            );
        }

        expect(result.answers).toEqual({ [questionId]: { noul: 0.1 } });
        expect(
            certificate.evaluations.map(
                ({ questionId: evaluatedId }) => evaluatedId,
            ),
        ).toEqual([questionId]);
        expect(requestBody(recordedRequest).questions).toEqual({
            q0: question,
        });
        expect(requestBody(recordedRequest).state).toMatchObject({
            review_source: "project",
            review_paths: [...PROJECT_FIXTURE_PATHS],
            project_source: input.sourceContext.map(
                ({ path, content, truncated }) => ({
                    path,
                    content,
                    truncated,
                }),
            ),
        });
        expectCloudflareRequests(http.requests, "clef-flash", 1);
        expectCertificateRequestHashes(certificate);

        await expect(request(input, { partitioned: true })).rejects.toThrow(
            "Audit scope cannot be narrowed by implicit project partitioning.",
        );
        expect(http.requests).toHaveLength(1);
    } finally {
        http.restore();
    }
});

test("TypeSafe input-limit failures do not publish a partial audit or partition the project", async () => {
    const http = captureHttp(() =>
        Response.json(
            { detail: { error_type: "max_tokens_exceeded" } },
            { status: 400 },
        ),
    );
    const warnings = captureWarnings();

    try {
        const outcome = await runReviewInTemporaryRepository("project", {
            provider: {
                name: "typesafe",
                apiKey: "partition-typesafe-fixture-key",
            },
        });

        if (outcome.status !== "ERROR")
            throw new Error("Expected input-limit failure to be fail-closed.");
        expect(outcome.exitCode).toBe(2);
        expect(outcome.message).toContain("Audit incomplete");
        expect(http.requests).toHaveLength(1);
        const request = http.requests[0];
        if (request === undefined)
            throw new Error("Expected the whole-project TypeSafe request.");
        expect(request.url).toBe("https://api.typesafe.ai/v1/systemone");
        expect(requestBody(request).model).toBe("jev-1.13.0");
        expect(requestBody(request).state.review_paths).toEqual([
            ...PROJECT_FIXTURE_PATHS,
        ]);
        expect(warnings.messages).toEqual([]);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("CLI help and version bypass invalid provider configuration without credentials, warning, or HTTP", async () => {
    const environment = { NOULINT_PROVIDER: "unsupported-provider" };
    const help = runCli(["--help"], { environment });
    const version = runCli(["--version"], { environment });
    const http = captureHttp();
    const warnings = captureWarnings();
    const log = captureConsoleMessages("log");

    try {
        const helpOutcome = await main(
            ["--help"],
            PROJECT_ROOT,
            undefined,
            environment,
        );
        const versionOutcome = await main(
            ["--version"],
            PROJECT_ROOT,
            undefined,
            environment,
        );

        expect(help.status).toBe(0);
        expect(help.stdout).toStartWith("Usage:\n");
        expect(help.stderr).toBe("");
        expect(version.status).toBe(0);
        expect(version.stdout).toMatch(/^noulint \S+/u);
        expect(version.stderr).toBe("");
        expect(helpOutcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(versionOutcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(warnings.messages).toEqual([]);
        expect(http.requests).toHaveLength(0);
        expect(help.stdout + version.stdout).not.toContain(TYPESAFE_KEY);
        expect(help.stdout + version.stdout).not.toContain(CLOUDFLARE_TOKEN);
    } finally {
        log.restore();
        warnings.restore();
        http.restore();
    }
});

test("CLI rejects unknown, empty, and conflicting provider configuration without echoing credentials", () => {
    const sharedEnvironment = {
        TYPESAFE_API_KEY: TYPESAFE_KEY,
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
    };
    const invalidConfigurations = [
        {
            environment: { ...sharedEnvironment, NOULINT_PROVIDER: "other" },
            message: "Invalid NOULINT_PROVIDER. Use typesafe or cloudflare.",
        },
        {
            environment: { ...sharedEnvironment, NOULINT_PROVIDER: "" },
            message: "Invalid NOULINT_PROVIDER. Use typesafe or cloudflare.",
        },
        {
            environment: {
                ...sharedEnvironment,
                NOULINT_PROVIDER: "cloudflare",
                NOULINT_API_KEY: "legacy-provider-conflict-key",
            },
            message:
                "Cloudflare cannot be combined with NOULINT_API_URL or NOULINT_API_KEY.",
        },
        {
            environment: {
                ...sharedEnvironment,
                NOULINT_PROVIDER: "cloudflare",
                NOULINT_API_URL: "https://proxy.example/review",
            },
            message:
                "Cloudflare cannot be combined with NOULINT_API_URL or NOULINT_API_KEY.",
        },
    ];

    for (const { environment, message } of invalidConfigurations) {
        const result = runCli([], { environment });

        expect(result.status).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr.trim()).toBe(`noulint: ${message}`);
        expect(result.stderr).not.toContain(TYPESAFE_KEY);
        expect(result.stderr).not.toContain(CLOUDFLARE_TOKEN);
        expect(result.stderr).not.toContain("legacy-provider-conflict-key");
    }
});

test("the real CLI does not load provider credentials from a repository .env", () => {
    const result = withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, ".env"),
            [
                "NOULINT_PROVIDER=cloudflare",
                `TYPESAFE_API_KEY=${TYPESAFE_KEY}`,
                `CLOUDFLARE_ACCOUNT_ID=${ACCOUNT_ID}`,
                `CLOUDFLARE_API_TOKEN=${CLOUDFLARE_TOKEN}`,
            ].join("\n"),
        );
        prepareReviewSource(cwd, "staged");
        return runCli(["--staged", "--cwd", cwd], { cwd });
    });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Missing TYPESAFE_API_KEY");
    expect(result.stderr).not.toContain(TYPESAFE_KEY);
    expect(result.stderr).not.toContain(CLOUDFLARE_TOKEN);
});
