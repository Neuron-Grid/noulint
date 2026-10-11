import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { main } from "@/src/cli/cli.ts";
import { createCliRunner } from "@/test/cli-test-helpers.ts";
import { withTemporaryRepository } from "@/test/git-test-helpers.ts";
import {
    ACCOUNT_ID,
    CLOUDFLARE_TOKEN,
    captureConsoleMessages,
    captureHttp,
    captureWarnings,
    expectCloudflareRequests,
    prepareReviewSource,
    runReviewInTemporaryRepository,
    successfulResponse,
    TYPESAFE_KEY,
} from "@/test/provider-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const runCli = createCliRunner({
    environment: { PATH: process.env["PATH"] ?? "" },
    executable: process.execPath,
    projectRoot: PROJECT_ROOT,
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
