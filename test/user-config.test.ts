import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    assertUserExclusionsUnchanged,
    readUserConfiguration,
} from "@/src/adapters/user-config.ts";
import {
    parseUserConfiguration,
    resolveCustomProviderCredentials,
} from "@/src/config/user-config.ts";

const provider = {
    base_url: "https://example.test/api///",
    model: "vendor-model-v1",
};
// Configuration objects enter the validator as untrusted input.
const config = (overrides: Record<string, unknown> = {}) => ({
    version: 1,
    model_provider: "team-api",
    model: "review-model",
    model_providers: { "team-api": provider },
    ...overrides,
});

test("normalizes custom and built-in selections with safe defaults", () => {
    expect(
        parseUserConfiguration(
            config({
                model_providers: {
                    "team-api": {
                        ...provider,
                        http_headers: { "X-Client": "noulint" },
                        env_http_headers: { "X-Tenant": "TENANT_HEADER" },
                        context_safety_margin_tokens: 0,
                    },
                },
            }),
        ),
    ).toMatchObject({
        model_provider: "team-api",
        model: "review-model",
        model_providers: {
            "team-api": {
                base_url: "https://example.test/api",
                model: "vendor-model-v1",
                response_model: { match: "exact", model: "vendor-model-v1" },
                http_headers: { "x-client": "noulint" },
                env_http_headers: { "x-tenant": "TENANT_HEADER" },
                context_window_tokens: 64_000,
                context_safety_margin_tokens: 0,
                max_input_bytes: 48_000,
                max_state_plus_longest_question_tokens: 32_000,
                state_question_safety_margin_tokens: 8_000,
                max_body_bytes: 1_048_576,
                max_response_bytes: 1_048_576,
                max_questions: null,
                timeout_ms: 30_000,
                readiness: { eligibility: "experimental-opt-in" },
            },
        },
    });
    expect(
        parseUserConfiguration({
            version: 1,
            model_provider: "typesafe",
            model: "jev",
        }),
    ).toMatchObject({
        model_provider: "typesafe",
        model: "jev",
        model_providers: {},
    });
});

const invalidConfigurations = [
    config({ unexpected: true }),
    config({ version: 2 }),
    config({ model_provider: "typesafe", model: "clef" }),
    config({ model_provider: "not-defined" }),
    config({ model_providers: { typesafe: provider } }),
    config({ model_providers: { "team-api": { ...provider, extra: 1 } } }),
    config({
        model_providers: {
            "team-api": { ...provider, base_url: "http://example.test" },
        },
    }),
    config({
        model_providers: {
            "team-api": {
                ...provider,
                response_model: { match: "prefix", prefix: " " },
            },
        },
    }),
    config({
        model_providers: {
            "team-api": { ...provider, env_key: "bad-name" },
        },
    }),
    ...[
        "Authorization",
        "Content-Type",
        "Accept",
        "Host",
        "Content-Length",
        "Content-Encoding",
        "Transfer-Encoding",
        "Connection",
        "Keep-Alive",
        "TE",
        "Trailer",
        "Upgrade",
        "Expect",
        "pRoXy-Authorization",
    ].map((name) =>
        config({
            model_providers: {
                "team-api": {
                    ...provider,
                    http_headers: { [name]: "x" },
                },
            },
        }),
    ),
    ...["bad\rvalue", "bad\nvalue", "bad\tvalue"].map((headerValue) =>
        config({
            model_providers: {
                "team-api": {
                    ...provider,
                    http_headers: { "X-Test": headerValue },
                },
            },
        }),
    ),
    config({
        model_providers: {
            "team-api": {
                ...provider,
                http_headers: { "X-Test": "value", "x-test": "other" },
            },
        },
    }),
    config({
        model_providers: {
            "team-api": {
                ...provider,
                http_headers: { "X-Test": "value" },
                env_http_headers: { "x-test": "HEADER_ENV" },
            },
        },
    }),
    config({
        model_providers: {
            "team-api": {
                ...provider,
                readiness: { eligibility: "baseline", validation: "ready" },
            },
        },
    }),
    config({
        model_providers: {
            "team-api": {
                ...provider,
                context_safety_margin_tokens: 64_000,
            },
        },
    }),
    ...[
        "http://127.0.0.1",
        "http://[::1]",
        "https://user:pass@example.test",
        "https://example.test?query",
        "https://example.test#fragment",
        "",
        "https://example.test?#",
    ].map((base_url) =>
        config({
            model_providers: {
                "team-api": { ...provider, base_url },
            },
        }),
    ),
    ...[
        { max_input_bytes: 0 },
        { max_body_bytes: 1.5 },
        { max_response_bytes: Number.NaN },
        {
            max_state_plus_longest_question_tokens: Number.POSITIVE_INFINITY,
        },
        { timeout_ms: 2_147_483_648 },
        { max_questions: 1.5 },
        { state_question_safety_margin_tokens: -1 },
    ].map((budgets) =>
        config({
            model_providers: {
                "team-api": { ...provider, ...budgets },
            },
        }),
    ),
    ...["typesafe", "cloudflare"].map((id) =>
        config({ model_providers: { [id]: provider } }),
    ),
    config({ model: 42 }),
    config({
        model_providers: {
            "team-api": {
                ...provider,
                readiness: { eligibility: "baseline", unknown: true },
            },
        },
    }),
    config({
        model_providers: {
            "team-api": {
                ...provider,
                response_model: {
                    match: "prefix",
                    prefix: "v-",
                    unknown: true,
                },
            },
        },
    }),
];

test("rejects invalid configuration declarations", () => {
    for (const value of invalidConfigurations) {
        expect(() => parseUserConfiguration(value)).toThrow();
    }
});

test("reads only the fixed user path and redacts parse and read errors", async () => {
    const home = await mkdtemp(join(tmpdir(), "noulint-user-config-"));
    const directory = join(home, ".config", "noulint");
    await mkdir(directory, { recursive: true });
    try {
        expect(
            await readUserConfiguration({ homeDirectory: home }),
        ).toBeUndefined();
        await writeFile(
            join(directory, "config.toml"),
            `version = 1\nmodel_provider = "typesafe"\nmodel = "jev"\n`,
        );
        expect(
            await readUserConfiguration({ homeDirectory: home }),
        ).toMatchObject({ model_provider: "typesafe", model: "jev" });
        const malformedSecret = randomUUID();
        await writeFile(
            join(directory, "config.toml"),
            `model = "${malformedSecret}`,
        );
        let message = "";
        try {
            await readUserConfiguration({ homeDirectory: home });
        } catch (error) {
            message = error instanceof Error ? error.message : "";
        }
        expect(message).toContain("TOML syntax is invalid");
        expect(message).not.toContain(malformedSecret);
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test("resolves only declared credential and header environment values", () => {
    const definition = parseUserConfiguration(
        config({
            model_providers: {
                "team-api": {
                    ...provider,
                    env_key: "TEAM_API_KEY",
                    http_headers: { "X-Client": "noulint" },
                    env_http_headers: { "X-Tenant": "TEAM_TENANT" },
                },
            },
        }),
    ).model_providers["team-api"];
    if (definition === undefined) throw new Error("fixture provider missing");
    const apiKey = randomUUID();
    const credential = resolveCustomProviderCredentials(definition, {
        TEAM_API_KEY: apiKey,
        TEAM_TENANT: "tenant-1",
    });
    expect(credential.bearerToken === apiKey).toBe(true);
    expect(credential.headers).toEqual({
        "x-client": "noulint",
        "x-tenant": "tenant-1",
    });
    for (const missing of [
        { TEAM_TENANT: "tenant-1" },
        { TEAM_API_KEY: "", TEAM_TENANT: "tenant-1" },
    ]) {
        expect(() =>
            resolveCustomProviderCredentials(definition, missing),
        ).toThrow("A configured provider credential is missing.");
    }
    const invalidEnvironment = randomUUID();
    expect(() =>
        resolveCustomProviderCredentials(definition, {
            TEAM_API_KEY: apiKey,
            TEAM_TENANT: `${invalidEnvironment}\n`,
        }),
    ).toThrow("Invalid user configuration");
});

test("preserves the valid __proto__ header token as an own property", () => {
    const httpHeaders = Object.fromEntries([["__proto__", "kept"]]);
    const result = parseUserConfiguration(
        config({
            model_providers: {
                "team-api": { ...provider, http_headers: httpHeaders },
            },
        }),
    );
    const headers = result.model_providers["team-api"]?.http_headers;
    expect(Object.hasOwn(headers ?? {}, "__proto__")).toBe(true);
    expect(
        Object.entries(headers ?? {}).find(
            ([name]) => name === "__proto__",
        )?.[1],
    ).toBe("kept");
});

test("rejects duplicate TOML keys, invalid UTF-8, and non-file read failures", async () => {
    const home = await mkdtemp(join(tmpdir(), "noulint-user-config-"));
    const directory = join(home, ".config", "noulint");
    await mkdir(directory, { recursive: true });
    const path = join(directory, "config.toml");
    try {
        await writeFile(
            path,
            `version = 1\nversion = 1\nmodel_provider = "typesafe"\nmodel = "jev"\n`,
        );
        await expect(
            readUserConfiguration({ homeDirectory: home }),
        ).rejects.toThrow("TOML syntax is invalid");
        await writeFile(path, Buffer.from([0xc3, 0x28]));
        await expect(
            readUserConfiguration({ homeDirectory: home }),
        ).rejects.toThrow("file must be valid UTF-8");
        await rm(path);
        await mkdir(path);
        await expect(
            readUserConfiguration({ homeDirectory: home }),
        ).rejects.toThrow("Unable to read user configuration.");
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test("rejects TOML date values where tables are required", () => {
    const invalidTomlTables = [
        `version = 1\nmodel_provider = "team-api"\nmodel = "review-model"\n[model_providers.team-api]\nbase_url = "https://example.test"\nmodel = "vendor"\nhttp_headers = 2026-10-23\n`,
        `version = 1\nmodel_provider = "team-api"\nmodel = "review-model"\n[model_providers.team-api]\nbase_url = "https://example.test"\nmodel = "vendor"\nenv_http_headers = 12:30:00\n`,
        `version = 1\nmodel_provider = "team-api"\nmodel = "review-model"\n[model_providers.team-api]\nbase_url = "https://example.test"\nmodel = "vendor"\nreadiness = 2026-10-23\n`,
        `version = 1\nmodel_provider = "team-api"\nmodel = "review-model"\nmodel_providers = 2026-10-23\n`,
        `version = 1\nmodel_provider = "team-api"\nmodel = "review-model"\nmodel_providers = { "team-api" = 2026-10-23 }\n`,
    ];
    for (const source of invalidTomlTables) {
        expect(() => parseUserConfiguration(Bun.TOML.parse(source))).toThrow();
    }
});

test("rechecks added, removed, and changed user exclusion policies", async () => {
    const home = join(tmpdir(), `noulint-${randomUUID()}`);
    const directory = join(home, ".config", "noulint");
    const path = join(directory, "config.toml");
    const write = (exclude: string | undefined) =>
        writeFile(
            path,
            `version = 1\nmodel_provider = "typesafe"\nmodel = "jev"\n${exclude ?? ""}`,
        );
    try {
        await mkdir(directory, { recursive: true });
        assertUserExclusionsUnchanged(undefined, home);
        await write('exclude = ["src/"]\n');
        expect(() => assertUserExclusionsUnchanged(undefined, home)).toThrow(
            "User exclusion configuration changed",
        );
        assertUserExclusionsUnchanged(["src/"], home);
        await write("exclude = []\n");
        expect(() => assertUserExclusionsUnchanged(["src/"], home)).toThrow(
            "User exclusion configuration changed",
        );
        expect(() => assertUserExclusionsUnchanged([], home)).not.toThrow();
        await rm(path);
        expect(() => assertUserExclusionsUnchanged([], home)).toThrow(
            "User configuration changed",
        );
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});
