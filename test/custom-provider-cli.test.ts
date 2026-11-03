import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import type { MeceCertificate } from "@/src/audit/mece/certificate.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import { main } from "@/src/cli/cli.ts";
import type { UserConfiguration } from "@/src/config/user-config.ts";
import { parseUserConfiguration } from "@/src/config/user-config.ts";
import type { ReviewOutput } from "@/src/reporting/model.ts";
import { runReview } from "@/src/review/review.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";
import { prepareReviewSource } from "@/test/provider-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const API_KEY = "custom-cli-api-key-fixture";
const TENANT_VALUE = "custom-cli-tenant-fixture";

const customConfiguration = (
    overrides: Record<string, unknown> = {},
    staticHeaderValue = "noulint-cli-test",
): UserConfiguration =>
    parseUserConfiguration({
        version: 1,
        model_provider: "team-api",
        model: "review-model",
        model_providers: {
            "team-api": {
                base_url: "https://gateway.example.test/custom///",
                model: "vendor-model-v1",
                response_model: {
                    match: "prefix",
                    prefix: "vendor-model-",
                },
                readiness: { eligibility: "baseline" },
                http_headers: { "X-Client": staticHeaderValue },
                env_http_headers: { "X-Tenant": "TEAM_TENANT_HEADER" },
                env_key: "TEAM_API_KEY",
            },
            "unused-api": {
                base_url: "https://unused.example.test",
                model: "unused-model",
                env_key: "UNUSED_API_KEY",
            },
        },
        ...overrides,
    });

const builtInConfiguration = (
    model_provider: "typesafe" | "cloudflare",
    model: "jev" | "clef" | "clef-flash",
) =>
    parseUserConfiguration({
        version: 1,
        model_provider,
        model,
    });

const captureFetch = (
    options: {
        reportedModel?: string;
        probability?: number;
        responseFor?: (index: number, body: string) => Response;
    } = {},
) => {
    const requests: { url: string; headers: Headers; body: string }[] = [];
    const fetch: Fetch = async (input, init) => {
        const body = String(init?.body);
        requests.push({
            url: String(input),
            headers: new Headers(init?.headers),
            body,
        });
        if (options.responseFor !== undefined)
            return options.responseFor(requests.length - 1, body);
        const request = JSON.parse(body) as {
            model: string;
            questions: Record<string, NoulQuestion>;
        };
        const answers = Object.fromEntries(
            Object.keys(request.questions).map((id) => [
                id,
                { type: "noul", noul: options.probability ?? 0.1 },
            ]),
        );
        const result = {
            model: options.reportedModel ?? request.model,
            answers,
            usage: { input_tokens: 7, output_tokens: 3 },
        };
        return String(input).includes("/ai/run/")
            ? Response.json({
                  success: true,
                  errors: [],
                  messages: [],
                  result,
              })
            : Response.json(result);
    };
    return { requests, fetch };
};

type CliReviewOverrides = {
    configuration?: UserConfiguration;
    assertExclusionOverrideUnchanged?: () => void;
    environment?: NodeJS.ProcessEnv;
    args?: readonly string[];
};

const runCliReview = (
    cwd: string,
    fetch: Fetch,
    {
        configuration,
        assertExclusionOverrideUnchanged,
        environment = {},
        args = ["--staged", "--cwd", cwd],
    }: CliReviewOverrides = {},
) => {
    const review: typeof runReview = (options) =>
        runReview({ ...options, fetch });
    const output: ReviewOutput = () => {};
    return main(args, PROJECT_ROOT, review, {
        environment,
        output,
        loadUserConfiguration: async () => configuration,
        ...(assertExclusionOverrideUnchanged === undefined
            ? {}
            : {
                  assertExclusionOverrideUnchanged,
              }),
    });
};

const preparedRepository = <T>(run: (cwd: string) => Promise<T>) =>
    withTemporaryRepository(async (cwd) => {
        prepareReviewSource(cwd, "staged");
        return run(cwd);
    });

test("CLI sends a custom provider request with its declared URL, model, and headers", async () => {
    const transport = captureFetch();
    const outcome = await preparedRepository((cwd) =>
        runCliReview(cwd, transport.fetch, {
            configuration: customConfiguration(),
            environment: {
                TEAM_API_KEY: API_KEY,
                TEAM_TENANT_HEADER: TENANT_VALUE,
                UNUSED_API_KEY: "unused-provider-key-fixture",
            },
        }),
    );

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.url).toBe(
        "https://gateway.example.test/custom/v1/systemone",
    );
    expect(transport.requests[0]?.headers.get("authorization")).toBe(
        `Bearer ${API_KEY}`,
    );
    expect(transport.requests[0]?.headers.get("x-client")).toBe(
        "noulint-cli-test",
    );
    expect(transport.requests[0]?.headers.get("x-tenant")).toBe(TENANT_VALUE);
    expect(JSON.parse(transport.requests[0]?.body ?? "{}").model).toBe(
        "vendor-model-v1",
    );
});

test.serial(
    "user empty exclusions override repository exclusions in CLI certificates",
    async () => {
        const transport = captureFetch();
        const temporaryDirectory = await mkdtemp(
            join("/tmp", "noulint-user-exclusions-"),
        );
        const certificatePath = join(temporaryDirectory, "certificate.json");
        try {
            const outcome = await preparedRepository((cwd) => {
                mkdirSync(join(cwd, ".noulint"), { recursive: true });
                writeFileSync(
                    join(cwd, ".noulint", "config.toml"),
                    'exclude = ["src/"]\n',
                );
                runGit(cwd, ["add", ".noulint/config.toml"]);
                return runCliReview(cwd, transport.fetch, {
                    configuration: customConfiguration({ exclude: [] }),
                    assertExclusionOverrideUnchanged: () => {},
                    environment: {
                        TEAM_API_KEY: API_KEY,
                        TEAM_TENANT_HEADER: TENANT_VALUE,
                    },
                    args: [
                        "--staged",
                        "--cwd",
                        cwd,
                        "--certificate",
                        certificatePath,
                    ],
                });
            });
            expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
            const bundle = JSON.parse(
                await readFile(certificatePath, "utf8"),
            ) as {
                certificates: MeceCertificate[];
            };
            const certificate = bundle.certificates[0];
            if (certificate === undefined)
                throw new Error("Expected certificate.");
            expect(
                certificate.snapshotManifest.exclusions.some(({ path }) =>
                    path.startsWith("src/"),
                ),
            ).toBe(false);
            expect(
                certificate.snapshotManifest.snapshot?.exclusionConfig,
            ).toMatchObject({ source: "user", exclude: [] });
        } finally {
            await rm(temporaryDirectory, { recursive: true, force: true });
        }
    },
);

test.serial(
    "CLI refuses certificate publication when user exclusions change during evaluation",
    async () => {
        const temporaryDirectory = await mkdtemp(
            join("/tmp", "noulint-user-exclusions-change-"),
        );
        const certificatePath = join(temporaryDirectory, "certificate.json");
        let changed = false;
        const transport = captureFetch({
            responseFor: (_index, body) => {
                changed = true;
                const request = JSON.parse(body) as {
                    model: string;
                    questions: Record<string, NoulQuestion>;
                };
                return Response.json({
                    model: request.model,
                    answers: Object.fromEntries(
                        Object.keys(request.questions).map((id) => [
                            id,
                            { type: "noul", noul: 0.1 },
                        ]),
                    ),
                    usage: { input_tokens: 7, output_tokens: 3 },
                });
            },
        });
        try {
            const outcome = await preparedRepository((cwd) =>
                runCliReview(cwd, transport.fetch, {
                    configuration: customConfiguration({
                        exclude: ["vendor/"],
                    }),
                    environment: {
                        TEAM_API_KEY: API_KEY,
                        TEAM_TENANT_HEADER: TENANT_VALUE,
                    },
                    args: [
                        "--staged",
                        "--cwd",
                        cwd,
                        "--certificate",
                        certificatePath,
                    ],
                    assertExclusionOverrideUnchanged: () => {
                        if (changed)
                            throw new Error(
                                "User exclusion configuration changed during the audit.",
                            );
                    },
                }),
            );
            expect(outcome.status).toBe("ERROR");
            expect(changed).toBe(true);
            expect(await Bun.file(certificatePath).exists()).toBe(false);
        } finally {
            await rm(temporaryDirectory, { recursive: true, force: true });
        }
    },
);

test.serial(
    "CLI certificate records custom provenance and excludes credential and header values",
    async () => {
        const apiKey = `api-${randomUUID()}`;
        const tenantValue = `tenant-${randomUUID()}`;
        const staticHeaderValue = `static-${randomUUID()}`;
        const transport = captureFetch();
        const temporaryDirectory = await mkdtemp(
            join("/tmp", "noulint-custom-provider-certificate-"),
        );
        const certificatePath = join(temporaryDirectory, "certificate.json");

        try {
            const outcome = await preparedRepository((cwd) =>
                runCliReview(cwd, transport.fetch, {
                    configuration: customConfiguration({}, staticHeaderValue),
                    environment: {
                        TEAM_API_KEY: apiKey,
                        TEAM_TENANT_HEADER: tenantValue,
                    },
                    args: [
                        "--staged",
                        "--cwd",
                        cwd,
                        "--certificate",
                        certificatePath,
                    ],
                }),
            );
            expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
            expect(transport.requests).toHaveLength(1);
            const serialized = await readFile(certificatePath, "utf8");
            const bundle = JSON.parse(serialized) as {
                version: 1;
                kind: "noulint-mece-certificates";
                certificates: MeceCertificate[];
            };
            const certificate = bundle.certificates[0];
            if (certificate === undefined || certificate.version !== 3)
                throw new Error("Expected a custom provider v3 certificate.");
            expect(bundle.version).toBe(1);
            expect(bundle.kind).toBe("noulint-mece-certificates");
            expect(certificate.binding.providerId).toBe(
                "custom-provider:team-api",
            );
            expect(certificate.binding.modelId).toBe(
                "custom-model:review-model",
            );
            expect(certificate.binding.definition).toMatchObject({
                origin: "user-config",
                baseUrl: "https://gateway.example.test/custom",
                headerNames: { http: ["x-client"], environment: ["x-tenant"] },
            });
            expect(certificate.readiness.status).toBe("pending-evidence");
            expect(serialized).not.toContain(apiKey);
            expect(serialized).not.toContain(tenantValue);
            expect(serialized).not.toContain(staticHeaderValue);
        } finally {
            await rm(temporaryDirectory, { recursive: true, force: true });
        }
    },
);

test("custom provider without env_key sends no Authorization header", async () => {
    const transport = captureFetch();
    const configuration = customConfiguration({
        model_providers: {
            "team-api": {
                base_url: "https://gateway.example.test",
                model: "vendor-model-v1",
                readiness: { eligibility: "baseline" },
            },
        },
    });
    const outcome = await preparedRepository((cwd) =>
        runCliReview(cwd, transport.fetch, { configuration }),
    );

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.headers.has("authorization")).toBe(false);
});

test("custom provider credentials are required only for the selected definition and only before send", async () => {
    const missingCredentials = [undefined, ""];
    for (const credential of missingCredentials) {
        const transport = captureFetch();
        const outcome = await preparedRepository((cwd) =>
            runCliReview(cwd, transport.fetch, {
                configuration: customConfiguration(),
                environment: {
                    ...(credential === undefined
                        ? {}
                        : { TEAM_API_KEY: credential }),
                    TEAM_TENANT_HEADER: TENANT_VALUE,
                },
            }),
        );

        if (outcome.status !== "ERROR")
            throw new Error("Expected missing provider credentials to fail.");
        expect(outcome.status).toBe("ERROR");
        expect(transport.requests).toHaveLength(0);
        expect(JSON.stringify(outcome)).not.toContain(API_KEY);
    }
});

test("experimental readiness blocks the default configuration before any request", async () => {
    const transport = captureFetch();
    const configuration = customConfiguration({
        model_providers: {
            "team-api": {
                base_url: "https://gateway.example.test",
                model: "vendor-model-v1",
            },
        },
    });
    const outcome = await preparedRepository((cwd) =>
        runCliReview(cwd, transport.fetch, { configuration }),
    );

    if (outcome.status !== "ERROR")
        throw new Error("Expected experimental readiness to fail closed.");
    expect(outcome.status).toBe("ERROR");
    expect(outcome.message).toContain("experimental");
    expect(transport.requests).toHaveLength(0);
});

test("NOULINT_PROVIDER may repeat the configured selection but conflicts fail before send", async () => {
    const transport = captureFetch();
    const matching = await preparedRepository((cwd) =>
        runCliReview(cwd, transport.fetch, {
            configuration: customConfiguration(),
            environment: {
                NOULINT_PROVIDER: "team-api",
                TEAM_API_KEY: API_KEY,
                TEAM_TENANT_HEADER: TENANT_VALUE,
            },
        }),
    );
    expect(matching).toEqual({ status: "PASS", exitCode: 0 });
    expect(transport.requests).toHaveLength(1);

    const conflictTransport = captureFetch();
    const conflicting = await preparedRepository((cwd) =>
        runCliReview(cwd, conflictTransport.fetch, {
            configuration: customConfiguration(),
            environment: { NOULINT_PROVIDER: "cloudflare" },
        }),
    );
    if (conflicting.status !== "ERROR")
        throw new Error("Expected a conflicting provider selection to fail.");
    expect(conflicting.status).toBe("ERROR");
    expect(conflictTransport.requests).toHaveLength(0);

    const legacyConflict = await preparedRepository((cwd) =>
        runCliReview(cwd, conflictTransport.fetch, {
            configuration: customConfiguration(),
            environment: {
                TEAM_API_KEY: API_KEY,
                TEAM_TENANT_HEADER: TENANT_VALUE,
                NOULINT_API_URL: "https://legacy.example.test",
            },
        }),
    );
    if (legacyConflict.status !== "ERROR")
        throw new Error("Expected a conflicting API URL to fail.");
    expect(legacyConflict.status).toBe("ERROR");
    expect(conflictTransport.requests).toHaveLength(0);
    expect(JSON.stringify(legacyConflict)).not.toContain(API_KEY);
});

test("built-in TOML selections accept matching environment choices and reject conflicts", async () => {
    const typesafeTransport = captureFetch({
        reportedModel: "jev-1.13.0",
    });
    const typesafe = await preparedRepository((cwd) =>
        runCliReview(cwd, typesafeTransport.fetch, {
            configuration: builtInConfiguration("typesafe", "jev"),
            environment: {
                NOULINT_PROVIDER: "typesafe",
                TYPESAFE_API_KEY: "built-in-typesafe-key-fixture",
            },
        }),
    );
    expect(typesafe).toEqual({ status: "PASS", exitCode: 0 });
    expect(typesafeTransport.requests).toHaveLength(1);
    expect(typesafeTransport.requests[0]?.url).toBe(
        "https://api.typesafe.ai/v1/systemone",
    );

    const cloudflareTransport = captureFetch();
    const cloudflare = await preparedRepository((cwd) =>
        runCliReview(cwd, cloudflareTransport.fetch, {
            configuration: builtInConfiguration("cloudflare", "clef-flash"),
            environment: {
                NOULINT_PROVIDER: "cloudflare",
                NOULINT_CLOUDFLARE_MODEL: "clef-flash",
                CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
                CLOUDFLARE_API_TOKEN: "built-in-cloudflare-token-fixture",
            },
            args: ["--experimental-provider", "--staged", "--cwd", cwd],
        }),
    );
    expect(cloudflare).toEqual({ status: "PASS", exitCode: 0 });
    expect(cloudflareTransport.requests).toHaveLength(1);
    expect(cloudflareTransport.requests[0]?.url).toBe(
        "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/run/@cf/cloudflare/clef-flash",
    );

    const providerConflictTransport = captureFetch({
        reportedModel: "jev-1.13.0",
    });
    const providerConflict = await preparedRepository((cwd) =>
        runCliReview(cwd, providerConflictTransport.fetch, {
            configuration: builtInConfiguration("typesafe", "jev"),
            environment: { NOULINT_PROVIDER: "cloudflare" },
        }),
    );
    expect(providerConflict.status).toBe("ERROR");
    expect(providerConflictTransport.requests).toHaveLength(0);

    const modelConflictTransport = captureFetch();
    const modelConflict = await preparedRepository((cwd) =>
        runCliReview(cwd, modelConflictTransport.fetch, {
            configuration: builtInConfiguration("cloudflare", "clef"),
            environment: {
                NOULINT_PROVIDER: "cloudflare",
                NOULINT_CLOUDFLARE_MODEL: "clef-flash",
            },
        }),
    );
    expect(modelConflict.status).toBe("ERROR");
    expect(modelConflictTransport.requests).toHaveLength(0);
});

test("CLI ignores a repository config.toml when no user configuration is loaded", async () => {
    const transport = captureFetch({ reportedModel: "jev-1.13.0" });
    const outcome = await withTemporaryRepository(async (cwd) => {
        writeFileSync(
            join(cwd, "config.toml"),
            [
                'model_provider = "team-api"',
                "[model_providers.team-api]",
                'base_url = "https://gateway.example.test"',
                'model = "vendor-model-v1"',
            ].join("\n"),
        );
        prepareReviewSource(cwd, "staged");
        return runCliReview(cwd, transport.fetch, {
            environment: { TYPESAFE_API_KEY: "typesafe-fallback-fixture" },
        });
    });

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.url).toBe(
        "https://api.typesafe.ai/v1/systemone",
    );
});

test("CLI keeps repository TOML strict when the config enters the staged snapshot", async () => {
    const transport = captureFetch({ reportedModel: "jev-1.13.0" });
    const invalidStrictConfig = await withTemporaryRepository(async (cwd) => {
        mkdirSync(join(cwd, ".noulint"));
        writeFileSync(
            join(cwd, ".noulint/config.toml"),
            'model_provider = "team-api"',
        );
        prepareReviewSource(cwd, "staged");
        runGit(cwd, ["add", ".noulint/config.toml"]);
        return runCliReview(cwd, transport.fetch, {
            environment: { TYPESAFE_API_KEY: "typesafe-fallback-fixture" },
        });
    });
    if (invalidStrictConfig.status !== "ERROR")
        throw new Error("Expected strict repository TOML validation to fail.");
    expect(invalidStrictConfig.status).toBe("ERROR");
    expect(invalidStrictConfig.message).toContain(".noulint/config.toml");
    expect(transport.requests).toHaveLength(0);
});

test("a final custom-provider failure stops baseline requests and records unsent questions", async () => {
    const transport = captureFetch({
        responseFor: () =>
            new Response("fixture provider failure", { status: 500 }),
    });
    const configuration = customConfiguration({
        model_providers: {
            "team-api": {
                base_url: "https://gateway.example.test",
                model: "vendor-model-v1",
                max_questions: 1,
                readiness: { eligibility: "baseline" },
            },
        },
    });
    const outcome = await preparedRepository((cwd) =>
        runCliReview(cwd, transport.fetch, { configuration }),
    );

    if (outcome.status !== "ERROR")
        throw new Error("Expected the failed provider audit to return ERROR.");
    expect(transport.requests).toHaveLength(4);
    expect(outcome.auditFailure?.lifecycle).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ questionState: "generated-not-sent" }),
        ]),
    );
});

test("a failed custom detail batch retries four times and stops later batches", async () => {
    const transport = captureFetch({
        probability: 0.95,
        responseFor: (index, body) => {
            if (index > 0)
                return new Response("fixture detail failure", { status: 500 });
            const request = JSON.parse(body) as {
                model: string;
                questions: Record<string, NoulQuestion>;
            };
            return Response.json({
                model: "vendor-model-v1",
                answers: Object.fromEntries(
                    Object.keys(request.questions).map((id) => [
                        id,
                        { type: "noul", noul: 0.95 },
                    ]),
                ),
                usage: { input_tokens: 7, output_tokens: 3 },
            });
        },
    });
    const configuration = customConfiguration({
        model_providers: {
            "team-api": {
                base_url: "https://gateway.example.test",
                model: "vendor-model-v1",
                readiness: { eligibility: "baseline" },
            },
        },
    });
    const outcome = await preparedRepository((cwd) =>
        runCliReview(cwd, transport.fetch, {
            configuration,
            args: ["--staged", "--details=all", "--cwd", cwd],
        }),
    );

    expect(outcome.status).toBe("ERROR");
    expect(transport.requests).toHaveLength(5);
    expect(transport.requests[0]?.body).not.toContain(":c");
    expect(transport.requests.slice(1).map(({ body }) => body)).toEqual(
        Array(4).fill(transport.requests[1]?.body),
    );
    expect(transport.requests[1]?.body).toContain(":c");
});

test("mixed custom response model names fail the audit even when each matches the prefix", async () => {
    const transport = captureFetch({
        responseFor: (index, body) => {
            const request = JSON.parse(body) as {
                questions: Record<string, NoulQuestion>;
            };
            return Response.json({
                model: index === 0 ? "vendor-model-a" : "vendor-model-b",
                answers: Object.fromEntries(
                    Object.keys(request.questions).map((id) => [
                        id,
                        { type: "noul", noul: 0.1 },
                    ]),
                ),
                usage: { input_tokens: 7, output_tokens: 3 },
            });
        },
    });
    const configuration = customConfiguration({
        model_providers: {
            "team-api": {
                base_url: "https://gateway.example.test",
                model: "vendor-model-v1",
                response_model: {
                    match: "prefix",
                    prefix: "vendor-model-",
                },
                max_questions: 1,
                readiness: { eligibility: "baseline" },
            },
        },
    });
    const outcome = await preparedRepository((cwd) =>
        runCliReview(cwd, transport.fetch, { configuration }),
    );

    if (outcome.status !== "ERROR")
        throw new Error("Expected mixed reported models to fail the audit.");
    const requestBodies = transport.requests.map(({ body }) => body);
    expect(requestBodies.length).toBe(20);
    expect(new Set(requestBodies).size).toBe(requestBodies.length);
    expect(outcome.message).toContain("finalization failed");
});

test("help and version do not load user configuration", async () => {
    const transport = captureFetch();
    let loads = 0;
    const review: typeof runReview = (options) =>
        runReview({ ...options, fetch: transport.fetch });
    const output: ReviewOutput = () => {};
    const runtime = {
        environment: { NOULINT_PROVIDER: "invalid" },
        output,
        loadUserConfiguration: async () => {
            loads += 1;
            return customConfiguration();
        },
    };

    expect(await main(["--help"], PROJECT_ROOT, review, runtime)).toEqual({
        status: "PASS",
        exitCode: 0,
    });
    expect(await main(["--version"], PROJECT_ROOT, review, runtime)).toEqual({
        status: "PASS",
        exitCode: 0,
    });
    expect(loads).toBe(0);
    expect(transport.requests).toHaveLength(0);
});
