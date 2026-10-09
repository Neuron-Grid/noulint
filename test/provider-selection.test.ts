import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { main } from "@/src/cli/cli.ts";
import { resolveApiConfig } from "@/src/config/api-config.ts";
import { createReviewRequest } from "@/src/review/client.ts";
import { collectReviewInput } from "@/src/review/source.ts";
import { runReview, type ReviewOptions } from "@/src/index.ts";
import type { ReviewResult } from "@/src/type/review/response.ts";

import { createClefTestTransport } from "@/test/clef-test-helpers.ts";
import { createCliRunner } from "@/test/cli-test-helpers.ts";
import {
    runGit,
    withTemporaryRepository,
} from "@/test/git-test-helpers.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const TYPESAFE_KEY = "provider-selection-typesafe-fixture-key";
const CLOUDFLARE_TOKEN = "provider-selection-cloudflare-fixture-token";


const runCli = createCliRunner({
    environment: { PATH: process.env["PATH"] ?? "" },
    executable: process.execPath,
    projectRoot: PROJECT_ROOT,
});

const successfulResponse = (probability = 0.1) =>
    Response.json({
        answers: completeReviewAnswers({
            F01_SHARED_MUTABLE_STATE: { noul: probability },
        }),
        model: "provider-selection-fixture-model",
        usage: { input_tokens: 7, output_tokens: 3 },
    });

const cloudflareBodyLimitResponse = () => Response.json({}, { status: 413 });

type RecordedRequest = {
    url: string;
    authorization: string | null;
    body: string;
};

const requestBody = (request: RecordedRequest) => JSON.parse(request.body);

const missingClefAnswerResponse = (
    model: "clef" | "clef-flash",
    request: RecordedRequest,
) => {
    const questionIds = Object.keys(requestBody(request).questions);
    return Response.json({
        success: true,
        errors: [],
        messages: [],
        result: {
            model,
            answers: Object.fromEntries(
                questionIds.slice(0, -1).map((id) => [id, { type: "noul", noul: 0.1 }]),
            ),
            usage: { input_tokens: 1, output_tokens: 0 },
        },
    });
};

const captureHttp = (
    responseFor: (index: number, request: RecordedRequest) => Response | Promise<Response> = () =>
        successfulResponse(),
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
                    authorization: new Headers(init?.headers).get("authorization"),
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

const captureWarnings = (events?: string[]) => captureConsoleMessages("warn", events);

const expectFailureUsageSummary = (messages: readonly string[], events: readonly string[]) => {
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((message) => message.startsWith("Overall "))).toBe(true);
    expect(messages.some((message) => message.includes("Audit integrity: verified;"))).toBe(false);
    expect(messages.some((message) => /\b(?:PASS|BLOCK)\b/.test(message))).toBe(false);
    expect(events.indexOf("log")).toBeGreaterThan(events.lastIndexOf("http"));
};

const clefAnswerByWireId = (
    probabilities: Parameters<typeof completeReviewAnswers>[0] = {},
) => Object.fromEntries(
    Object.values(completeReviewAnswers(probabilities)).map((answer, index) => [
        `q${index}`,
        answer.noul,
    ]),
);

type ClefUsageResponder = (request: RecordedRequest) => Promise<Response>;
type ClefResponseFor = (
    index: number,
    request: RecordedRequest,
    respondWithUsageCounter: ClefUsageResponder,
) => Response | Promise<Response>;
type ClefHttpOptions = {
    answerById?: Record<string, number>;
    ceiling?: number;
    inputTokenOverridesByState?: Record<string, readonly number[]>;
    onRequest?: () => void;
};

const captureClefHttp = (
    responseFor?: ClefResponseFor,
    options: ClefHttpOptions = {},
) => {
    const transport = createClefTestTransport({
        answerById: options.answerById ?? clefAnswerByWireId(),
        ...(options.ceiling === undefined ? {} : { ceiling: options.ceiling }),
        ...(options.inputTokenOverridesByState === undefined
            ? {}
            : { inputTokenOverridesByState: options.inputTokenOverridesByState }),
    });
    const fixtureBackedRequests: RecordedRequest[] = [];
    const respondWithUsageCounter: ClefUsageResponder = async (request) => {
        fixtureBackedRequests.push(request);
        return transport.fetch(request.url, { body: request.body });
    };
    const http = captureHttp(
        (index, request) => responseFor
            ? responseFor(index, request, respondWithUsageCounter)
            : respondWithUsageCounter(request),
        options.onRequest,
    );

    return {
        ...http,
        fixtureBackedRequests,
        fixtureRequests: transport.requests,
    };
};

const clefReviewState = (request: RecordedRequest) => {
    const state = requestBody(request).state;
    if (typeof state !== "string") return undefined;

    try {
        const parsed = JSON.parse(state);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) &&
                Array.isArray(parsed.review_paths)
            ? parsed
            : undefined;
    } catch {
        return undefined;
    }
};

const logicalActualRequestKey = (request: RecordedRequest) => {
    if (clefReviewState(request) === undefined) return undefined;
    return `${requestBody(request).state}\n${JSON.stringify(requestBody(request).questions)}`;
};

// The actual state is sent at the start, repeat, and closing check of each completed evaluation.
const createLogicalActualRequestTracker = () => {
    const occurrences = new Map<string, number>();
    let nextIndex = 0;

    return (request: RecordedRequest) => {
        const key = logicalActualRequestKey(request);
        if (key === undefined) return undefined;

        const occurrence = occurrences.get(key) ?? 0;
        occurrences.set(key, occurrence + 1);
        if (occurrence % 3 !== 0) return undefined;

        const index = nextIndex;
        nextIndex += 1;
        return index;
    };
};

const logicalActualRequests = (requests: readonly RecordedRequest[]) => {
    const track = createLogicalActualRequestTracker();
    return requests.filter((request) => track(request) !== undefined);
};

const isDetailRequest = (request: RecordedRequest) => {
    const questions: unknown = requestBody(request).questions;
    if (typeof questions !== "object" || questions === null || Array.isArray(questions)) {
        return false;
    }
    return Object.values(questions).some((question: unknown) => {
        if (typeof question !== "object" || question === null || !("instructions" in question)) {
            return false;
        }
        const instructions = question.instructions;
        return typeof instructions === "string" && instructions.includes("Evaluate only candidate");
    });
};

const expectClefWireRequests = (
    http: ReturnType<typeof captureClefHttp>,
    model: "clef" | "clef-flash",
    requireEveryRequestToUseUsageCounter = true,
) => {
    expect(http.requests.length).toBeGreaterThan(0);
    expect(http.requests.every(({ url, authorization }) =>
        url === `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/@cf/cloudflare/${model}` &&
        authorization === `Bearer ${CLOUDFLARE_TOKEN}`
    )).toBe(true);
    for (const request of http.requests) {
        const body = requestBody(request);
        expect(body.model).toBe(model);
        expect(typeof body.state).toBe("string");
        const reviewState = clefReviewState(request);
        if (reviewState !== undefined) {
            expect(body.state).toBe(JSON.stringify(reviewState));
            expect(typeof reviewState.review_source).toBe("string");
        }
        const questionIds = Object.keys(body.questions);
        expect(questionIds.length).toBeGreaterThanOrEqual(1);
        expect(questionIds.length).toBeLessThanOrEqual(64);
        expect(questionIds).toEqual(questionIds.map((_, index) => `q${index}`));
    }
    expect(http.fixtureRequests.map(({ body }) => body)).toEqual(
        http.fixtureBackedRequests.map(requestBody),
    );
    if (requireEveryRequestToUseUsageCounter) {
        expect(http.fixtureBackedRequests).toEqual(http.requests);
    }
};

const expectVerifiedQuestionCoverage = (
    requestEvidence: ReviewResult["requestEvidence"],
    questionIds: readonly string[],
) => {
    expect(requestEvidence?.flatMap(({ questionIds: batch }) => batch)).toEqual([...questionIds]);
    expect(requestEvidence?.every(({ evidence }) =>
        evidence.integrityStatus === "verified" &&
        evidence.method === "cloudflare-clef-usage-dense-plateau-v2"
    )).toBe(true);
};


const prepareReviewSource = (
    cwd: string,
    source: ReviewOptions["source"],
) => {
    if (source === "project") {
        mkdirSync(join(cwd, "src", "app"), { recursive: true });
        mkdirSync(join(cwd, "src", "server"), { recursive: true });
        mkdirSync(join(cwd, "tools"), { recursive: true });
        writeFileSync(join(cwd, "src", "app", "page.ts"), "export const page = true;\n");
        writeFileSync(join(cwd, "src", "server", "index.ts"), "export const server = true;\n");
        writeFileSync(join(cwd, "tools", "check.ts"), "export const check = true;\n");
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
        "apiKey" | "apiKeyEnvironmentVariable" | "apiUrl" | "provider"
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

const cloudflareProviderFor = (model: "clef" | "clef-flash") => ({
    name: "cloudflare",
    accountId: ACCOUNT_ID,
    apiToken: CLOUDFLARE_TOKEN,
    model,
} satisfies NonNullable<ReviewOptions["provider"]>);
const cloudflareProvider = cloudflareProviderFor("clef-flash");
const PROJECT_FIXTURE_PATHS = [
    "src/app/page.ts",
    "src/server/index.ts",
    "tools/check.ts",
    "tracked.ts",
] as const;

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
            message: "Invalid NOULINT_CLOUDFLARE_MODEL. Use clef or clef-flash.",
        },
        {
            environment: {
                NOULINT_PROVIDER: "cloudflare",
                CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                CLOUDFLARE_API_TOKEN: secret,
                NOULINT_CLOUDFLARE_MODEL: "",
            },
            message: "Invalid NOULINT_CLOUDFLARE_MODEL. Use clef or clef-flash.",
        },
        {
            environment: {
                NOULINT_PROVIDER: "cloudflare",
                CLOUDFLARE_ACCOUNT_ID: `malformed-${secret}`,
                CLOUDFLARE_API_TOKEN: secret,
            },
            message: "Invalid CLOUDFLARE_ACCOUNT_ID. Use the 32-character hexadecimal account ID.",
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
    const http = captureHttp((index) => successfulResponse(index === 1 ? 0.95 : 0.1));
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
        connectionOptions: Pick<ReviewOptions, "apiKey" | "apiUrl" | "provider">;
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
            http.requests.map(({ url, authorization }) => ({ url, authorization })),
        ).toEqual(
            cases.map(({ url, authorization }) => ({ url, authorization })),
        );
        expect(
            http.requests.map(({ body }) => JSON.parse(body).model),
        ).toEqual(["jev-latest", "jev-latest"]);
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
                message: "Do not combine provider options with legacy apiKey, apiUrl, or apiKeyEnvironmentVariable.",
            });
            expect(JSON.stringify(outcome)).not.toContain(nestedKey);
            expect(JSON.stringify(outcome)).not.toContain("legacy-provider-conflict-key");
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
        expect(http.requests.map(({ url, authorization }) => ({ url, authorization }))).toEqual([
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
        message: "Missing TYPESAFE_API_KEY. Set it in the environment before a review is required.",
    } as const;

    try {
        const cliOutcome = await withTemporaryRepository((cwd) => {
            prepareReviewSource(cwd, "staged");
            return main(
                ["--staged", "--cwd", cwd],
                PROJECT_ROOT,
                undefined,
                {
                    NOULINT_PROVIDER: "typesafe",
                    CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                    CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
                },
            );
        });
        process.env["TYPESAFE_API_KEY"] = TYPESAFE_KEY;
        process.env["NOULINT_PROVIDER"] = "cloudflare";
        const libraryOutcome = await runReviewInTemporaryRepository("staged");

        expect(cliOutcome).toEqual(missingKey);
        expect(libraryOutcome).toEqual(missingKey);
        expect(http.requests).toHaveLength(0);
    } finally {
        if (previousApiKey === undefined) delete process.env["TYPESAFE_API_KEY"];
        else process.env["TYPESAFE_API_KEY"] = previousApiKey;
        if (previousProvider === undefined) delete process.env["NOULINT_PROVIDER"];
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
            return main(
                ["--staged", "--cwd", cwd],
                PROJECT_ROOT,
                undefined,
                {
                    NOULINT_PROVIDER: "cloudflare",
                    CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
                    TYPESAFE_API_KEY: typesafeKey,
                },
            );
        });

        expect(outcome).toEqual({
            status: "ERROR",
            exitCode: 2,
            message: "Missing CLOUDFLARE_ACCOUNT_ID. Set it before a review is required.",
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
            return main(
                ["--staged", "--cwd", cwd],
                PROJECT_ROOT,
                undefined,
                {
                    NOULINT_PROVIDER: "cloudflare",
                    CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                    TYPESAFE_API_KEY: TYPESAFE_KEY,
                },
            );
        });

        expect(outcome).toEqual({
            status: "ERROR",
            exitCode: 2,
            message: "Missing CLOUDFLARE_API_TOKEN. Set it before a review is required.",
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
        expect(await ignoredDiff.outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(http.requests).toHaveLength(0);
        expect(warnings.messages).toEqual([
            "SKIP source context for sensitive path: credentials.json",
        ]);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("the CLI verifies a Cloudflare review without a completeness warning", async () => {
    const events: string[] = [];
    const warnings = captureWarnings(events);
    const http = captureClefHttp(undefined, { onRequest: () => events.push("http") });

    try {
        const outcome = await withTemporaryRepository((cwd) => {
            prepareReviewSource(cwd, "staged");
            return main(
                ["--staged", "--cwd", cwd],
                PROJECT_ROOT,
                undefined,
                {
                    NOULINT_PROVIDER: "cloudflare",
                    CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                    CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
                    NOULINT_CLOUDFLARE_MODEL: "clef-flash",
                },
            );
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(warnings.messages).toEqual([]);
        expect(events).toHaveLength(http.requests.length);
        expect(events.every((event) => event === "http")).toBe(true);
        expect(logicalActualRequests(http.requests)).toHaveLength(1);
        expectClefWireRequests(http, "clef-flash");
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("the public API verifies a Cloudflare review without a completeness warning", async () => {
    const events: string[] = [];
    const warnings = captureWarnings(events);
    const http = captureClefHttp(undefined, { onRequest: () => events.push("http") });

    try {
        const outcome = await runReviewInTemporaryRepository("diff", {
            provider: cloudflareProviderFor("clef"),
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(warnings.messages).toEqual([]);
        expect(events).toHaveLength(http.requests.length);
        expect(events.every((event) => event === "http")).toBe(true);
        expect(logicalActualRequests(http.requests)).toHaveLength(1);
        expectClefWireRequests(http, "clef");
    } finally {
        warnings.restore();
        http.restore();
    }
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} returns ERROR for a partial Cloudflare answer set`, async () => {
        const http = captureClefHttp((_index, request) =>
            missingClefAnswerResponse(model, request),
        );
        const warnings = captureWarnings();

        try {
            const outcome = await runReviewInTemporaryRepository("diff", {
                provider: cloudflareProviderFor(model),
            });

            expect(outcome.status).toBe("ERROR");
            expect(outcome.exitCode).toBe(2);
            expect(JSON.stringify(outcome)).not.toContain(CLOUDFLARE_TOKEN);
            expect(logicalActualRequests(http.requests)).toHaveLength(1);
            expect(http.requests).toHaveLength(1);
            expectClefWireRequests(http, model, false);
            expect(warnings.messages).toEqual([]);
        } finally {
            warnings.restore();
            http.restore();
        }
    });
}

test("Cloudflare detail review succeeds with restored IDs and reports partial detail failure", async () => {
    const probabilities = {
        F01_SHARED_MUTABLE_STATE: { noul: 0.84 },
    };

    for (const detailFailure of [false, true]) {
        const events: string[] = [];
        const trackActualRequest = createLogicalActualRequestTracker();
        const http = captureClefHttp((_, request, respondWithUsageCounter) => {
            const isLogicalFirst = trackActualRequest(request) !== undefined;
            return detailFailure && isLogicalFirst && isDetailRequest(request)
                ? missingClefAnswerResponse("clef-flash", request)
                : respondWithUsageCounter(request);
        }, {
            answerById: clefAnswerByWireId(probabilities),
            onRequest: () => events.push("http"),
        });
        const warnings = captureWarnings(events);
        const output = captureConsoleMessages("log", events);
        const errors = captureConsoleMessages("error", events);

        try {
            const outcome = await runReviewInTemporaryRepository(
                "diff",
                { provider: cloudflareProvider },
                "all",
            );

            const actualRequests = logicalActualRequests(http.requests);
            expect(actualRequests).toHaveLength(2);
            const detailRequest = actualRequests.find(isDetailRequest);
            if (detailRequest === undefined) {
                throw new Error("Expected the detail HTTP request.");
            }
            expectClefWireRequests(http, "clef-flash", !detailFailure);
            if (detailFailure) {
                expect(outcome).toEqual({
                    status: "ERROR",
                    exitCode: 2,
                    message: "Review request failed: Detail review request failed.",
                });
                expect(warnings.messages).toEqual([]);
                expectFailureUsageSummary(output.messages, events);
                expect(errors.messages).toEqual([]);
            } else {
                expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
                expect(warnings.messages).toEqual([
                    "WARN      F01_SHARED_MUTABLE_STATE: 0.840",
                    "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.840",
                ]);
                expect(output.messages).toContain("  Local result: WARN; p=0.840");
                expect(errors.messages).toEqual([]);
                expect(events.indexOf("log")).toBeGreaterThan(events.lastIndexOf("http"));
                expect(events.indexOf("warning")).toBeGreaterThan(events.lastIndexOf("http"));
            }

            const detailQuestions = requestBody(detailRequest).questions;
            expect(Object.keys(detailQuestions)).toEqual(["q0"]);
            expect(detailQuestions.q0.instructions).toContain(
                "Evaluate only candidate",
            );
        } finally {
            errors.restore();
            output.restore();
            warnings.restore();
            http.restore();
        }
    }
});

test("nonempty Cloudflare sources send verified requests with or without details", async () => {
    const http = captureClefHttp();
    const warnings = captureWarnings();

    try {
        for (const source of ["diff", "project", "staged", "working-tree"] as const) {
            for (const details of [undefined, "all"] as const) {
                const outcome = await runReviewInTemporaryRepository(
                    source,
                    { provider: cloudflareProvider },
                    details,
                );

                expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
            }
        }

        expect(logicalActualRequests(http.requests)).toHaveLength(8);
        expectClefWireRequests(http, "clef-flash");
        expect(warnings.messages).toEqual([]);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("CLEF reports known usage alongside a synthetic calibration HTTP failure", async () => {
    const events: string[] = [];
    const paddingPrefix = "0 ".repeat(32);
    const http = captureClefHttp((_, request, respondWithUsageCounter) => {
        const state = requestBody(request).state;
        if (typeof state === "string" && state.startsWith(paddingPrefix)) {
            return Response.json({
                success: false,
                errors: [{ code: 5021, message: "synthetic context estimate" }],
                messages: [],
            }, { status: 413 });
        }
        return respondWithUsageCounter(request);
    }, { onRequest: () => events.push("http") });
    const warnings = captureWarnings(events);
    const output = captureConsoleMessages("log", events);

    try {
        const outcome = await runReviewInTemporaryRepository("diff", {
            provider: cloudflareProvider,
        });

        if (outcome.status !== "ERROR") {
            throw new Error("Expected the Cloudflare calibration request to fail.");
        }
        expect(outcome.message).toContain("conformance hit the Hosted context estimate limit");
        expect(http.requests).toHaveLength(4);
        expect(http.fixtureBackedRequests).toHaveLength(3);
        const knownUsage = http.fixtureRequests.reduce(
            (total, request) => ({
                requests: total.requests + 1,
                input_tokens: total.input_tokens + request.usage.input_tokens,
                output_tokens: total.output_tokens + request.usage.output_tokens,
            }),
            { requests: 0, input_tokens: 0, output_tokens: 0 },
        );
        expect(output.messages).toContain(
            `Overall integrity/conformance usage: known usage requests=${knownUsage.requests}, known input=${knownUsage.input_tokens}, known output=${knownUsage.output_tokens} tokens; unknown usage requests=1`,
        );
        expect(output.messages).toContain(
            `Overall total provider usage: known usage requests=${knownUsage.requests}, known input=${knownUsage.input_tokens}, known output=${knownUsage.output_tokens} tokens; unknown usage requests=1`,
        );
        expect(warnings.messages).toEqual([]);
        expect(events.indexOf("log")).toBeGreaterThan(events.lastIndexOf("http"));
    } finally {
        output.restore();
        warnings.restore();
        http.restore();
    }
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} stops an HTTP 413 project before sending semantically incomplete partitions`, async () => {
        const events: string[] = [];
        const http = captureClefHttp(() => cloudflareBodyLimitResponse(), {
            onRequest: () => events.push("http"),
        });
        const warnings = captureWarnings();
        const log = captureConsoleMessages("log", events);
        try {
            const outcome = await runReviewInTemporaryRepository("project", {
                provider: cloudflareProviderFor(model),
            });
            expect(logicalActualRequests(http.requests)).toHaveLength(1);
            expect(http.requests).toHaveLength(1);
            expectClefWireRequests(http, model, false);
            expect(warnings.messages).toEqual([]);
            expect(outcome).toEqual({
                status: "ERROR", exitCode: 2,
                message: "Review request failed: Project audit incomplete: cross-partition semantic coverage is unverifiable. No partition requests were sent.",
            });
            expectFailureUsageSummary(log.messages, events);
        } finally {
            log.restore();
            warnings.restore();
            http.restore();
        }
    });
}

test("a single-file project and a diff stop after HTTP 413 without partitioning", async () => {
    const projectHttp = captureClefHttp(() => cloudflareBodyLimitResponse());
    const projectWarnings = captureWarnings();

    try {
        const projectOutcome = await withTemporaryRepository((cwd) => {
            runGit(cwd, ["rm", "tracked.ts"]);
            writeFileSync(join(cwd, "single.ts"), "export const single = true;\n");
            const input = collectReviewInput(cwd, "project");
            expect(input.sourceContext.map((file) => file.path)).toEqual(["single.ts"]);
            return runReview({
                cwd,
                source: "project",
                provider: cloudflareProvider,
            });
        });

        if (projectOutcome.status !== "ERROR") {
            throw new Error("Expected the single-file project request to fail.");
        }
        expect(projectOutcome.exitCode).toBe(2);
        expect(projectOutcome.message).toContain("HTTP 413");
        expect(projectOutcome.message).toContain(
            '["single.ts"] cannot be split further without truncating a file.',
        );
        expect(logicalActualRequests(projectHttp.requests)).toHaveLength(1);
        expect(projectHttp.requests).toHaveLength(1);
        expectClefWireRequests(projectHttp, "clef-flash", false);
        expect(projectWarnings.messages).toEqual([]);
    } finally {
        projectWarnings.restore();
        projectHttp.restore();
    }

    const diffHttp = captureClefHttp(() => cloudflareBodyLimitResponse());
    const diffWarnings = captureWarnings();
    try {
        const diffOutcome = await runReviewInTemporaryRepository("diff", {
            provider: cloudflareProvider,
        });

        if (diffOutcome.status !== "ERROR") {
            throw new Error("Expected the diff request to fail.");
        }
        expect(diffOutcome.exitCode).toBe(2);
        expect(diffOutcome.message).toContain("HTTP 413");
        expect(logicalActualRequests(diffHttp.requests)).toHaveLength(1);
        expect(diffHttp.requests).toHaveLength(1);
        expectClefWireRequests(diffHttp, "clef-flash", false);
        expect(diffWarnings.messages).toEqual([]);
    } finally {
        diffWarnings.restore();
        diffHttp.restore();
    }
});

test("Clef stops InputLimit projects and reports all rejected calibration usage", async () => {
    const usageCeiling = 50_000;
    const inputTokenOverridesByState: Record<string, readonly number[]> = {};
    const trackActualRequest = createLogicalActualRequestTracker();
    const events: string[] = [];
    const http = captureClefHttp((_, request, respondWithUsageCounter) => {
        if (trackActualRequest(request) === 0) {
            const state = requestBody(request).state;
            if (typeof state !== "string") {
                throw new Error("Expected the whole-project Clef state to be a JSON string.");
            }
            inputTokenOverridesByState[state] = [usageCeiling, usageCeiling];
        }
        return respondWithUsageCounter(request);
    }, {
        ceiling: usageCeiling,
        inputTokenOverridesByState,
        onRequest: () => events.push("http"),
    });
    const warnings = captureWarnings();
    const output = captureConsoleMessages("log", events);

    try {
        const outcome = await runReviewInTemporaryRepository("project", {
            provider: cloudflareProvider,
        });

        expect(warnings.messages).toEqual([]);
        const actualRequests = logicalActualRequests(http.requests);
        expect(actualRequests).toHaveLength(1);
        const actualStates = actualRequests.map(clefReviewState);
        const wholeProjectState = actualStates[0];
        if (wholeProjectState === undefined) {
            throw new Error("Expected the initial whole-project Clef request.");
        }
        expect(wholeProjectState.review_paths).toEqual([...PROJECT_FIXTURE_PATHS]);
        expect(wholeProjectState.review_scope).toBeUndefined();

        expectClefWireRequests(http, "clef-flash");
        expect(outcome).toEqual({
            status: "ERROR",
            exitCode: 2,
            message:
                "Review request failed: Project audit incomplete: cross-partition semantic coverage is unverifiable. No partition requests were sent.",
        });
        expectFailureUsageSummary(output.messages, events);
        const providerUsage = http.fixtureRequests.reduce(
            (total, request) => ({
                requests: total.requests + 1,
                input_tokens: total.input_tokens + request.usage.input_tokens,
                output_tokens: total.output_tokens + request.usage.output_tokens,
            }),
            { requests: 0, input_tokens: 0, output_tokens: 0 },
        );
        expect(output.messages).toContain(
            `Overall total provider usage: known usage requests=${providerUsage.requests}, known input=${providerUsage.input_tokens}, known output=${providerUsage.output_tokens} tokens; unknown usage requests=0`,
        );
        expect(output.messages.some((line) =>
            /^Overall evaluation usage: known usage requests=0, .*; unknown usage requests=0$/.test(line),
        )).toBe(true);
    } finally {
        output.restore();
        warnings.restore();
        http.restore();
    }
});

test("detail batches split on HTTP 413 and report a single-question failure", async () => {
    const probabilities = {
        F01_SHARED_MUTABLE_STATE: { noul: 0.84 },
    };

    for (const singleQuestionFails of [false, true]) {
        const trackActualRequest = createLogicalActualRequestTracker();
        let detailRequestIndex = 0;
        const events: string[] = [];
        const http = captureClefHttp((_, request, respondWithUsageCounter) => {
            const logicalIndex = trackActualRequest(request);
            if (logicalIndex !== undefined && isDetailRequest(request)) {
                const detailIndex = detailRequestIndex;
                detailRequestIndex += 1;
                if (detailIndex === 0 || singleQuestionFails && detailIndex < 3) {
                    return cloudflareBodyLimitResponse();
                }
            }
            return respondWithUsageCounter(request);
        }, {
            answerById: clefAnswerByWireId(probabilities),
            onRequest: () => events.push("http"),
        });
        const warnings = captureWarnings(events);
        const output = captureConsoleMessages("log", events);
        const errors = captureConsoleMessages("error", events);

        try {
            const outcome = await runReviewInTemporaryRepository(
                "project",
                { provider: cloudflareProvider },
                "all",
            );

            const detailRequests = logicalActualRequests(http.requests).filter(isDetailRequest);
            const questionCounts = detailRequests.map((request) =>
                Object.keys(requestBody(request).questions).length,
            );
            expect(questionCounts).toEqual(
                singleQuestionFails ? [4, 2, 1, 1, 2] : [4, 2, 2],
            );
            expectClefWireRequests(http, "clef-flash", false);
            if (singleQuestionFails) {
                expect(outcome).toEqual({
                    status: "ERROR",
                    exitCode: 2,
                    message: "Review request failed: Detail review request failed.",
                });
                expect(warnings.messages).toEqual([]);
                expectFailureUsageSummary(output.messages, events);
                expect(errors.messages).toEqual([]);
            } else {
                expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
                expect(warnings.messages).toEqual([
                    "WARN      F01_SHARED_MUTABLE_STATE: 0.840",
                    "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.840",
                ]);
                expect(errors.messages).toEqual([]);
                expect(events.indexOf("log")).toBeGreaterThan(events.lastIndexOf("http"));
                expect(events.indexOf("warning")).toBeGreaterThan(events.lastIndexOf("http"));
            }
        } finally {
            errors.restore();
            output.restore();
            warnings.restore();
            http.restore();
        }
    }
});

test("partitioned and colon-ID detail requests preserve verified answers for both Clef models", async () => {
    const input = withTemporaryRepository((cwd) => {
        prepareReviewSource(cwd, "project");
        return collectReviewInput(cwd, "project");
    });
    const detailQuestionId = "F01_SHARED_MUTABLE_STATE:src/app/page.ts#L1";
    const detailQuestion = {
        type: "noul",
        instructions: "Evaluate only the named detail candidate.",
    } as const;

    for (const model of ["clef", "clef-flash"] as const) {
        const http = captureClefHttp();
        const request = createReviewRequest({ provider: cloudflareProviderFor(model) });

        try {
            const partitioned = await request(input, { partitioned: true });
            const detail = await request(
                input,
                { partitioned: false },
                {
                    questionOverride: { [detailQuestionId]: detailQuestion },
                    detailFocusPolicy: "Evaluate only the named detail candidate.",
                },
            );

            expect(partitioned.model).toBe(model);
            expect(Object.keys(partitioned.answers)).toEqual(
                Object.keys(completeReviewAnswers()),
            );
            expect(partitioned.answers["F01_SHARED_MUTABLE_STATE"]).toEqual({ noul: 0.1 });
            expect(partitioned.answers).not.toHaveProperty("q0");
            expectVerifiedQuestionCoverage(
                partitioned.requestEvidence,
                Object.keys(completeReviewAnswers()),
            );
            expect(detail).toMatchObject({
                model,
                answers: { [detailQuestionId]: { noul: 0.1 } },
            });
            expectVerifiedQuestionCoverage(detail.requestEvidence, [detailQuestionId]);
            expect(detail.usage.input_tokens).toBeGreaterThan(0);
            expect(detail.usage.output_tokens).toBeGreaterThan(0);

            const actualRequests = logicalActualRequests(http.requests);
            expect(actualRequests).toHaveLength(2);
            expectClefWireRequests(http, model);
            const partitionRequest = actualRequests[0];
            const detailRequest = actualRequests[1];
            if (!partitionRequest || !detailRequest) {
                throw new Error("Expected partitioned and detail HTTP requests.");
            }
            const partitionState = clefReviewState(partitionRequest);
            if (partitionState === undefined) {
                throw new Error("Expected a string-serialized partition state.");
            }
            expect(partitionState.review_scope).toBe("partition");
            expect(requestBody(detailRequest).questions).toEqual({ q0: detailQuestion });
        } finally {
            http.restore();
        }
    }
});

test("Clef detail question coverage is complete across the 64-question wire batches", async () => {
    const input = withTemporaryRepository((cwd) => {
        prepareReviewSource(cwd, "project");
        return collectReviewInput(cwd, "project");
    });
    const questionIds = Array.from({ length: 65 }, (_, index) => `detail-question-${index}`);
    const questionOverride = Object.fromEntries(questionIds.map((id, index) => [id, {
        type: "noul" as const,
        instructions: `Evaluate detail candidate ${index}.`,
    }]));
    const answerById = Object.fromEntries(
        Array.from({ length: 64 }, (_, index) => [`q${index}`, 0.1]),
    );

    for (const model of ["clef", "clef-flash"] as const) {
        const http = captureClefHttp(undefined, { answerById });
        const request = createReviewRequest({ provider: cloudflareProviderFor(model) });

        try {
            const result = await request(
                input,
                { partitioned: false },
                {
                    questionOverride,
                    detailFocusPolicy: "Evaluate only each selected detail candidate.",
                },
            );

            expect(result.answers).toEqual(
                Object.fromEntries(questionIds.map((id) => [id, { noul: 0.1 }])),
            );
            expect(result.requestEvidence?.map(({ questionIds: batch }) => batch)).toEqual([
                questionIds.slice(0, 64),
                questionIds.slice(64),
            ]);
            expectVerifiedQuestionCoverage(result.requestEvidence, questionIds);
            const actualUsage = result.requestEvidence?.map(({ evidence }) => {
                const sample = evidence.usage.find(({ stage }) => stage === "actual-1");
                if (
                    sample === undefined ||
                    typeof sample.inputTokens !== "number" ||
                    typeof sample.outputTokens !== "number"
                ) {
                    throw new Error("Expected measured usage for every actual detail batch.");
                }
                return sample;
            });
            if (actualUsage === undefined) {
                throw new Error("Expected verified detail batch evidence.");
            }
            expect(result.usage).toEqual({
                input_tokens: actualUsage.reduce((sum, sample) => sum + sample.inputTokens, 0),
                output_tokens: actualUsage.reduce((sum, sample) => sum + sample.outputTokens, 0),
            });

            const actualRequests = logicalActualRequests(http.requests);
            expect(actualRequests).toHaveLength(2);
            expect(actualRequests.map((request) =>
                Object.keys(requestBody(request).questions).length,
            )).toEqual([64, 1]);
            expectClefWireRequests(http, model);
        } finally {
            http.restore();
        }
    }
});

test("TypeSafe keeps its token-limit warning and partitions the project", async () => {
    const http = captureHttp((index) =>
        index === 0
            ? Response.json(
                  { detail: { error_type: "max_tokens_exceeded" } },
                  { status: 400 },
              )
            : successfulResponse(),
    );
    const warnings = captureWarnings();

    try {
        const outcome = await runReviewInTemporaryRepository("project", {
            provider: {
                name: "typesafe",
                apiKey: "partition-typesafe-fixture-key",
            },
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(http.requests).toHaveLength(4);
        expect(http.requests.every(({ url }) => url === "https://api.typesafe.ai/v1/systemone")).toBe(true);
        expect(warnings.messages).toContain(
            "Project token limit exceeded; switching to partitioned review. This is not equivalent to a whole-project review: cross-partition relationships are not evaluated together.",
        );

        const projectPaths = http.requests.map(({ body }) =>
            JSON.parse(body).state.review_paths,
        );
        const wholeProject = projectPaths[0];
        if (wholeProject === undefined) {
            throw new Error("Expected the initial whole-project request.");
        }
        const partitions = projectPaths.slice(1);
        expect(wholeProject).toHaveLength(4);
        expect(partitions.map((paths) => paths.length).sort()).toEqual([1, 1, 2]);
        expect(partitions.flat().sort()).toEqual([...wholeProject].sort());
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
        const helpOutcome = await main(["--help"], PROJECT_ROOT, undefined, environment);
        const versionOutcome = await main(["--version"], PROJECT_ROOT, undefined, environment);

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
            message: "Cloudflare cannot be combined with NOULINT_API_URL or NOULINT_API_KEY.",
        },
        {
            environment: {
                ...sharedEnvironment,
                NOULINT_PROVIDER: "cloudflare",
                NOULINT_API_URL: "https://proxy.example/review",
            },
            message: "Cloudflare cannot be combined with NOULINT_API_URL or NOULINT_API_KEY.",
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
