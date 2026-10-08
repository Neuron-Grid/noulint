import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { main } from "@/src/cli/cli.ts";
import { resolveApiConfig } from "@/src/config/api-config.ts";
import { createReviewRequest } from "@/src/review/client.ts";
import { collectReviewInput } from "@/src/review/source.ts";
import { runReview, type ReviewOptions } from "@/src/index.ts";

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
const CLEF_WARNING_MESSAGE =
    "Cloudflare Clef may silently truncate input. Input completeness is not verified; PASS does not guarantee that all supplied source was evaluated.";
const PROJECT_BODY_LIMIT_WARNING =
    "Project request body size limit exceeded; switching to partitioned review. This is not equivalent to a whole-project review: cross-partition relationships are not evaluated together.";
const PARTITION_BODY_LIMIT_WARNING =
    "Partition exceeded the request body size limit; splitting it further.";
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

const successfulClefResponse = (
    model: "clef" | "clef-flash",
    {
        questionCount,
        missingLastAnswer = false,
        probabilities,
    }: {
        questionCount?: number;
        missingLastAnswer?: boolean;
        probabilities?: Parameters<typeof completeReviewAnswers>[0];
    } = {},
) => {
    const answers = Object.entries(completeReviewAnswers(probabilities));
    const requestedAnswers = answers.slice(0, questionCount ?? answers.length);
    const returnedAnswers = missingLastAnswer
        ? requestedAnswers.slice(0, -1)
        : requestedAnswers;

    return Response.json({
        success: true,
        errors: [],
        messages: [],
        result: {
            model,
            answers: Object.fromEntries(
                returnedAnswers.map(([, answer], index) => [`q${index}`, answer]),
            ),
            usage: { input_tokens: 7, output_tokens: 3 },
        },
    });
};

type RecordedRequest = {
    url: string;
    authorization: string | null;
    body: string;
};

const requestBody = (request: RecordedRequest) => JSON.parse(request.body);

const captureHttp = (
    responseFor: (index: number, request: RecordedRequest) => Response = () =>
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

const captureWarnings = (events?: string[]) => {
    const messages: string[] = [];
    const warning = spyOn(console, "warn").mockImplementation((message) => {
        messages.push(String(message));
        events?.push("warning");
    });

    return { messages, restore: () => warning.mockRestore() };
};

const expectProjectPartitionCoverage = (requests: readonly RecordedRequest[]) => {
    const projectPaths = requests.map(
        (request) => requestBody(request).state.review_paths,
    );
    const wholeProject = projectPaths[0];
    if (!wholeProject) {
        throw new Error("Expected the whole-project request.");
    }

    const finalPartitions = projectPaths.slice(2);
    expect([...wholeProject].sort()).toEqual([...PROJECT_FIXTURE_PATHS]);
    expect(finalPartitions.map((paths) => paths.length).sort()).toEqual([1, 1, 1, 1]);
    expect(finalPartitions.flat().sort()).toEqual([...PROJECT_FIXTURE_PATHS]);
    expect(new Set(finalPartitions.flat()).size).toBe(PROJECT_FIXTURE_PATHS.length);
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

test("Cloudflare no-reviewable projects and ignored-only diffs pass without credentials, Clef warning, or HTTP", async () => {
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
        expect(warnings.messages).not.toContain(CLEF_WARNING_MESSAGE);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("the CLI warns before sending a Cloudflare review and then succeeds", async () => {
    const events: string[] = [];
    const warnings = captureWarnings(events);
    const http = captureHttp(
        () => successfulClefResponse("clef-flash"),
        () => events.push("http"),
    );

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
        expect(warnings.messages).toEqual([CLEF_WARNING_MESSAGE]);
        expect(events).toEqual(["warning", "http"]);
        expect(http.requests).toHaveLength(1);
    } finally {
        warnings.restore();
        http.restore();
    }
});

test("the public API warns before sending a Cloudflare review and then succeeds", async () => {
    const events: string[] = [];
    const warnings = captureWarnings(events);
    const http = captureHttp(
        () => successfulClefResponse("clef"),
        () => events.push("http"),
    );

    try {
        const outcome = await runReviewInTemporaryRepository("diff", {
            provider: cloudflareProviderFor("clef"),
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(warnings.messages).toEqual([CLEF_WARNING_MESSAGE]);
        expect(events).toEqual(["warning", "http"]);
        expect(http.requests).toHaveLength(1);
    } finally {
        warnings.restore();
        http.restore();
    }
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} returns ERROR for a partial Cloudflare answer set`, async () => {
        const http = captureHttp(() =>
            successfulClefResponse(model, { missingLastAnswer: true }),
        );
        const warnings = captureWarnings();

        try {
            const outcome = await runReviewInTemporaryRepository("diff", {
                provider: cloudflareProviderFor(model),
            });

            expect(outcome.status).toBe("ERROR");
            expect(outcome.exitCode).toBe(2);
            expect(JSON.stringify(outcome)).not.toContain(CLOUDFLARE_TOKEN);
            expect(http.requests).toHaveLength(1);
            expect(warnings.messages).toEqual([CLEF_WARNING_MESSAGE]);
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
        const http = captureHttp((index) =>
            successfulClefResponse("clef-flash", {
                questionCount: index === 0 ? 20 : 1,
                missingLastAnswer: detailFailure && index === 1,
                probabilities,
            }),
        );
        const warnings = captureWarnings();
        const output: string[] = [];
        const errors: string[] = [];
        const log = spyOn(console, "log").mockImplementation((message) => {
            output.push(String(message));
        });
        const error = spyOn(console, "error").mockImplementation((message) => {
            errors.push(String(message));
        });

        try {
            const outcome = await runReviewInTemporaryRepository(
                "diff",
                { provider: cloudflareProvider },
                "all",
            );

            expect(http.requests).toHaveLength(2);
            expect(
                warnings.messages.filter((message) => message === CLEF_WARNING_MESSAGE),
            ).toHaveLength(1);
            if (detailFailure) {
                expect(outcome.status).toBe("ERROR");
                expect(outcome.exitCode).toBe(2);
                expect(errors).toContain(
                    "Local detail API failed; raw error details are omitted.",
                );
            } else {
                expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
                expect(output).toContain("  Local result: WARN; p=0.840");
            }

            const detailRequest = http.requests[1];
            if (!detailRequest) {
                throw new Error("Expected the detail HTTP request.");
            }
            const detailQuestions = JSON.parse(detailRequest.body).questions;
            expect(Object.keys(detailQuestions)).toEqual(["q0"]);
            expect(detailQuestions.q0.instructions).toContain(
                "Evaluate only candidate",
            );
        } finally {
            error.mockRestore();
            log.mockRestore();
            warnings.restore();
            http.restore();
        }
    }
});

test("nonempty Cloudflare sources send review requests with or without details", async () => {
    const http = captureHttp(() => successfulClefResponse("clef-flash"));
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

        expect(http.requests).toHaveLength(8);
        expect(
            http.requests.map(({ url, authorization }) => ({ url, authorization })),
        ).toEqual(
            Array.from({ length: 8 }, () => ({
                url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/@cf/cloudflare/clef-flash`,
                authorization: `Bearer ${CLOUDFLARE_TOKEN}`,
            })),
        );
        expect(warnings.messages).toEqual(
            Array.from({ length: 8 }, () => CLEF_WARNING_MESSAGE),
        );
    } finally {
        warnings.restore();
        http.restore();
    }
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} recursively partitions HTTP 413 projects without losing paths`, async () => {
        for (const failedLeaf of [false, true]) {
            const http = captureHttp((index) => {
                if (index < 2) {
                    return cloudflareBodyLimitResponse();
                }
                return failedLeaf && index === 3
                    ? successfulClefResponse(model, { missingLastAnswer: true })
                    : successfulClefResponse(model);
            });
            const warnings = captureWarnings();

            try {
                const outcome = await runReviewInTemporaryRepository("project", {
                    provider: cloudflareProviderFor(model),
                });

                expect(http.requests).toHaveLength(6);
                expectProjectPartitionCoverage(http.requests);
                expect(
                    warnings.messages.filter(
                        (message) =>
                            message === PROJECT_BODY_LIMIT_WARNING ||
                            message === PARTITION_BODY_LIMIT_WARNING,
                    ),
                ).toEqual([
                    PROJECT_BODY_LIMIT_WARNING,
                    PARTITION_BODY_LIMIT_WARNING,
                ]);
                expect(
                    warnings.messages.filter((message) => message === CLEF_WARNING_MESSAGE),
                ).toHaveLength(1);
                if (failedLeaf) {
                    expect(outcome).toEqual({
                        status: "ERROR",
                        exitCode: 2,
                        message:
                            "Partitioned project review: ERROR; 3 completed, 1 incomplete, 0 BLOCK partition(s).",
                    });
                } else {
                    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
                }
            } finally {
                warnings.restore();
                http.restore();
            }
        }
    });
}

test("a single-file project and a diff stop after HTTP 413 without partitioning", async () => {
    const projectHttp = captureHttp(() => cloudflareBodyLimitResponse());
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
        expect(projectHttp.requests).toHaveLength(1);
        expect(
            projectWarnings.messages.some((message) =>
                message.startsWith("Project request body size limit exceeded"),
            ),
        ).toBe(false);
    } finally {
        projectWarnings.restore();
        projectHttp.restore();
    }

    const diffHttp = captureHttp(() => cloudflareBodyLimitResponse());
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
        expect(diffHttp.requests).toHaveLength(1);
        expect(
            diffWarnings.messages.some((message) =>
                message.startsWith("Project request body size limit exceeded"),
            ),
        ).toBe(false);
    } finally {
        diffWarnings.restore();
        diffHttp.restore();
    }
});

test("detail batches split on HTTP 413 and report a single-question failure", async () => {
    const probabilities = {
        F01_SHARED_MUTABLE_STATE: { noul: 0.84 },
    };

    for (const singleQuestionFails of [false, true]) {
        const http = captureHttp((index, request) => {
            if (
                index === 1 ||
                (singleQuestionFails && (index === 2 || index === 3))
            ) {
                return cloudflareBodyLimitResponse();
            }

            const questionCount = index === 0
                ? 20
                : Object.keys(requestBody(request).questions).length;
            return successfulClefResponse("clef-flash", {
                questionCount,
                probabilities,
            });
        });
        const warnings = captureWarnings();
        const errors: string[] = [];
        const error = spyOn(console, "error").mockImplementation((message) => {
            errors.push(String(message));
        });

        try {
            const outcome = await runReviewInTemporaryRepository(
                "project",
                { provider: cloudflareProvider },
                "all",
            );

            const questionCounts = http.requests.slice(1).map((request) =>
                Object.keys(requestBody(request).questions).length,
            );
            expect(questionCounts).toEqual(
                singleQuestionFails ? [4, 2, 1, 1, 2] : [4, 2, 2],
            );
            expect(
                warnings.messages.filter((message) => message === CLEF_WARNING_MESSAGE),
            ).toHaveLength(1);
            if (singleQuestionFails) {
                expect(outcome.status).toBe("ERROR");
                expect(outcome.exitCode).toBe(2);
                expect(errors).toContain(
                    "Local detail API failed; raw error details are omitted.",
                );
            } else {
                expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
                expect(
                    errors.some((message) => message.includes("Partition result: ERROR.")),
                ).toBe(false);
            }
        } finally {
            error.mockRestore();
            warnings.restore();
            http.restore();
        }
    }
});

test("partitioned and colon-ID detail requests succeed for both Clef models", async () => {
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
        const http = captureHttp((index) =>
            successfulClefResponse(model, { questionCount: index === 0 ? 20 : 1 }),
        );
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
            expect(detail).toEqual({
                model,
                answers: { [detailQuestionId]: { noul: 0.1 } },
                usage: { input_tokens: 7, output_tokens: 3 },
            });
            expect(http.requests).toHaveLength(2);

            const partitionRequest = http.requests[0];
            const detailRequest = http.requests[1];
            if (!partitionRequest || !detailRequest) {
                throw new Error("Expected partitioned and detail HTTP requests.");
            }
            expect(JSON.parse(partitionRequest.body).state.review_scope).toBe("partition");
            expect(JSON.parse(detailRequest.body).questions).toEqual({
                q0: detailQuestion,
            });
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
    const log = spyOn(console, "log").mockImplementation(() => {});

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
        log.mockRestore();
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
