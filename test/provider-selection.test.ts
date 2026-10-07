import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { main } from "@/src/cli/cli.ts";
import { resolveApiConfig } from "@/src/config/api-config.ts";
import { createReviewRequest } from "@/src/review/client.ts";
import { collectReviewInput } from "@/src/review/source.ts";
import { runReview, type ReviewOptions } from "@/src/index.ts";
import type { Fetch } from "@/src/type/review/request.ts";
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
const CLEF_COMPLETENESS_MESSAGE =
    "Clef review is unavailable: the provider may silently truncate state and input completeness cannot be verified. No review content was sent. Use TypeSafe or wait for a verified completeness contract.";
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

type RecordedRequest = {
    url: string;
    authorization: string | null;
    body: string;
};

const captureHttp = (responseFor: (index: number) => Response = () => successfulResponse()) => {
    const requests: RecordedRequest[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
            async (
                input: Parameters<typeof globalThis.fetch>[0],
                init?: RequestInit,
            ) => {
                requests.push({
                    url: String(input),
                    authorization: new Headers(init?.headers).get("authorization"),
                    body: String(init?.body),
                });
                return responseFor(requests.length - 1);
            },
            { preconnect: globalThis.fetch.preconnect },
        ),
    );

    return { requests, restore: () => fetch.mockRestore() };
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

const cloudflareProvider = {
    name: "cloudflare",
    accountId: ACCOUNT_ID,
    apiToken: CLOUDFLARE_TOKEN,
    model: "clef-flash",
} satisfies NonNullable<ReviewOptions["provider"]>;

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

test("an empty diff succeeds with Cloudflare selected and no credentials or HTTP", async () => {
    const http = captureHttp();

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
    } finally {
        http.restore();
    }
});

test("Cloudflare no-reviewable projects and ignored-only diffs pass without credentials or HTTP", async () => {
    const http = captureHttp();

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
    } finally {
        http.restore();
    }
});

test("nonempty Cloudflare sources fail before HTTP with or without details", async () => {
    const http = captureHttp();
    const expectedMessage = `Review request failed: ${CLEF_COMPLETENESS_MESSAGE}`;

    try {
        for (const source of ["diff", "project", "staged", "working-tree"] as const) {
            for (const details of [undefined, "all"] as const) {
                const outcome = await runReviewInTemporaryRepository(
                    source,
                    { provider: cloudflareProvider },
                    details,
                );

                expect(outcome).toEqual({
                    status: "ERROR",
                    exitCode: 2,
                    message: expectedMessage,
                });
                expect(JSON.stringify(outcome)).not.toContain(CLOUDFLARE_TOKEN);
            }
        }

        expect(http.requests).toHaveLength(0);
    } finally {
        http.restore();
    }
});

test("direct partitioned and detail requests fail for both Clef models before HTTP", async () => {
    const input = withTemporaryRepository((cwd) => {
        prepareReviewSource(cwd, "project");
        return collectReviewInput(cwd, "project");
    });
    let httpRequests = 0;
    const fetch: Fetch = async () => {
        httpRequests += 1;
        return Response.json({});
    };

    for (const model of ["clef", "clef-flash"] as const) {
        const request = createReviewRequest({
            provider: {
                name: "cloudflare",
                accountId: ACCOUNT_ID,
                apiToken: CLOUDFLARE_TOKEN,
                model,
            },
            fetch,
        });

        await expect(request(input, { partitioned: true })).rejects.toThrow(
            CLEF_COMPLETENESS_MESSAGE,
        );
        await expect(
            request(
                input,
                { partitioned: false },
                {
                    questionOverride: {
                        DETAIL_FIXTURE: {
                            type: "noul",
                            instructions: "Evaluate only the named detail candidate.",
                        },
                    },
                    detailFocusPolicy: "Evaluate only the named detail candidate.",
                },
            ),
        ).rejects.toThrow(CLEF_COMPLETENESS_MESSAGE);
    }

    expect(httpRequests).toBe(0);
});

test("TypeSafe still partitions a project after a token-limit response", async () => {
    const http = captureHttp((index) =>
        index === 0
            ? Response.json(
                  { detail: { error_type: "max_tokens_exceeded" } },
                  { status: 400 },
              )
            : successfulResponse(),
    );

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
        http.restore();
    }
});

test("CLI help and version bypass invalid provider configuration", () => {
    const environment = {
        NOULINT_PROVIDER: "unsupported-provider",
        TYPESAFE_API_KEY: TYPESAFE_KEY,
        CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
    };
    const help = runCli(["--help"], { environment });
    const version = runCli(["--version"], { environment });

    expect(help.status).toBe(0);
    expect(help.stdout).toStartWith("Usage:\n");
    expect(help.stderr).toBe("");
    expect(version.status).toBe(0);
    expect(version.stdout).toMatch(/^noulint \S+/u);
    expect(version.stderr).toBe("");
    expect(help.stdout + version.stdout).not.toContain(TYPESAFE_KEY);
    expect(help.stdout + version.stdout).not.toContain(CLOUDFLARE_TOKEN);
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
