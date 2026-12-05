import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import packageMetadata from "@/package.json" with { type: "json" };
import { main } from "@/src/cli/cli.ts";
import type { ReviewOptions } from "@/src/review/review.ts";
import {
    createCliRunner,
    withoutApiCredentials,
} from "@/test/cli-test-helpers.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const runCli = createCliRunner({
    environment: { PATH: process.env["PATH"] ?? "" },
    executable: process.execPath,
    projectRoot: PROJECT_ROOT,
});

test("CLI target options preserve their existing behavior", () => {
    withTemporaryRepository((cwd) => {
        for (const args of [
            [cwd],
            ["-C", cwd],
            ["--cwd", cwd],
            [`-C=${cwd}`],
            [`--cwd=${cwd}`],
        ]) {
            const result = runCli(args);

            expect(result.status).toBe(0);
            expect(result.stdout.trim()).toBe("No git diff changes.");
            expect(result.stderr).toBe("");
        }

        const help = runCli(["--help"]);
        expect(help.status).toBe(0);
        expect(help.stdout).toStartWith("Usage:\n");

        for (const [args, message] of [
            [["--cwd"], "noulint: --cwd requires a path."],
            [
                [cwd, "--cwd", cwd],
                "noulint: Specify the target repository only once.",
            ],
            [["--unknown"], "noulint: Unknown option: --unknown"],
            [
                ["--project", "--staged"],
                "noulint: Specify only one review mode.",
            ],
        ] as const) {
            const result = runCli(args);

            expect(result.status).toBe(2);
            expect(result.stderr.trim()).toBe(message);
        }
    });
});

test("CLI selects diff, staged, project, and working-tree alias modes", async () => {
    const receivedSources: string[] = [];

    const outcomes = await withTemporaryRepository((cwd) =>
        Promise.all(
            [[], ["--staged"], ["--project"], ["--working-tree"]].map(
                (modeArgs) =>
                    main(
                        [...modeArgs, "--cwd", cwd],
                        PROJECT_ROOT,
                        async (options) => {
                            receivedSources.push(options.source);
                            return { status: "PASS", exitCode: 0 };
                        },
                        {
                            environment: {},
                            loadUserConfiguration: async () => undefined,
                            assertExclusionOverrideUnchanged: () => {},
                        },
                    ),
            ),
        ),
    );

    expect(outcomes.every((outcome) => outcome.exitCode === 0)).toBe(true);
    expect(receivedSources).toEqual(["diff", "staged", "project", "diff"]);
});

test("help and version succeed without Git, an API key, or .env loading", () => {
    const cwd = mkdtempSync(join(tmpdir(), "noulint-cli-test-"));
    const dotenvKey = "dotenv-key-must-not-be-loaded";

    try {
        writeFileSync(join(cwd, ".env"), `TYPESAFE_API_KEY=${dotenvKey}\n`);

        const help = runCli(["--help"], {
            cwd,
            environment: { PATH: "" },
        });
        expect(help.status).toBe(0);
        expect(help.stdout).toStartWith("Usage:\n");
        expect(help.stdout).not.toContain(dotenvKey);
        expect(help.stdout).toContain(
            "Built-in rules and their --details questions permit line-aligned partitions.",
        );
        expect(help.stdout).toContain(
            "cross-partition semantic completeness is not proven.",
        );
        expect(help.stdout).not.toContain(
            "require the whole context in each evaluation.",
        );
        expect(help.stderr).toBe("");

        const version = runCli(["--version"], {
            cwd,
            environment: { PATH: "" },
        });
        expect(version.status).toBe(0);
        expect(version.stdout.trim()).toBe(
            `noulint ${packageMetadata.version}`,
        );
        expect(version.stdout).not.toContain(dotenvKey);
        expect(version.stderr).toBe("");
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
});

test("CLI forwards details only when the option was supplied", async () => {
    const received: Array<{
        source: ReviewOptions["source"];
        hasDetails: boolean;
        details: ReviewOptions["details"];
    }> = [];

    const outcomes = await withTemporaryRepository((cwd) =>
        Promise.all(
            [
                ["--cwd", cwd],
                ["--cwd", cwd, "--details", "3"],
                ["--project", "--cwd", cwd, "--details=all"],
                ["--staged", "--cwd", cwd, "--details", "0"],
            ].map((args) =>
                main(
                    args,
                    PROJECT_ROOT,
                    async (options) => {
                        received.push({
                            source: options.source,
                            hasDetails: Object.hasOwn(options, "details"),
                            details: options.details,
                        });
                        return { status: "PASS", exitCode: 0 };
                    },
                    {
                        environment: {},
                        loadUserConfiguration: async () => undefined,
                        assertExclusionOverrideUnchanged: () => {},
                    },
                ),
            ),
        ),
    );
    expect(outcomes.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0, 0]);

    expect(received).toEqual([
        { source: "diff", hasDetails: false, details: undefined },
        { source: "diff", hasDetails: true, details: 3 },
        { source: "project", hasDetails: true, details: "all" },
        { source: "staged", hasDetails: true, details: 0 },
    ]);
});

test("CLI selects the key environment variable from the endpoint configuration", async () => {
    const receivedConfigurations: Array<{
        apiKey: string | undefined;
        apiKeyEnvironmentVariable: string | undefined;
        apiUrl: string | undefined;
    }> = [];
    const configurations = [
        {
            environment: { TYPESAFE_API_KEY: "  default-api-key  " },
            expected: {
                apiKey: "default-api-key",
                apiKeyEnvironmentVariable: "TYPESAFE_API_KEY",
                apiUrl: "https://api.typesafe.ai",
            },
        },
        {
            environment: {
                NOULINT_API_URL: "https://proxy.example/review/",
                NOULINT_API_KEY: "  custom-api-key  ",
                TYPESAFE_API_KEY: "must-not-be-used",
            },
            expected: {
                apiKey: "custom-api-key",
                apiKeyEnvironmentVariable: "NOULINT_API_KEY",
                apiUrl: "https://proxy.example/review",
            },
        },
        {
            environment: {
                NOULINT_API_URL: "https://proxy.example/review",
                TYPESAFE_API_KEY: "must-not-fall-back",
            },
            expected: {
                apiKey: undefined,
                apiKeyEnvironmentVariable: "NOULINT_API_KEY",
                apiUrl: "https://proxy.example/review",
            },
        },
    ];

    const outcomes = await withTemporaryRepository((cwd) =>
        Promise.all(
            configurations.map(({ environment }) =>
                main(
                    ["--cwd", cwd],
                    PROJECT_ROOT,
                    async (options) => {
                        receivedConfigurations.push({
                            apiKey: options.apiKey,
                            apiKeyEnvironmentVariable:
                                options.apiKeyEnvironmentVariable,
                            apiUrl: options.apiUrl,
                        });
                        return { status: "PASS", exitCode: 0 };
                    },
                    {
                        environment,
                        loadUserConfiguration: async () => undefined,
                        assertExclusionOverrideUnchanged: () => {},
                    },
                ),
            ),
        ),
    );

    expect(outcomes.map((outcome) => outcome.exitCode)).toEqual([0, 0, 0]);
    expect(receivedConfigurations).toEqual(
        configurations.map(({ expected }) => expected),
    );
});

test("CLI rejects orphan custom keys and invalid endpoint URLs safely", async () => {
    const invalidConfigurations = [
        {
            environment: {
                NOULINT_API_KEY: "orphan-key-secret",
                TYPESAFE_API_KEY: "default-key-secret",
            },
            expectedMessage:
                "Invalid API configuration. NOULINT_API_KEY requires NOULINT_API_URL.",
            secret: "orphan-key-secret",
        },
        {
            environment: { NOULINT_API_URL: "" },
            expectedMessage:
                "Invalid NOULINT_API_URL. Use an absolute HTTPS URL without credentials, query, or fragment.",
            secret: "",
        },
        {
            environment: {
                NOULINT_API_URL: "https://user:unsafe-url-secret@proxy.example",
            },
            expectedMessage:
                "Invalid NOULINT_API_URL. Use an absolute HTTPS URL without credentials, query, or fragment.",
            secret: "unsafe-url-secret",
        },
    ];
    let reviewCalls = 0;
    const review = async () => {
        reviewCalls += 1;
        return { status: "PASS", exitCode: 0 } as const;
    };

    const outcomes = await withTemporaryRepository((cwd) =>
        Promise.all(
            invalidConfigurations.map(({ environment }) =>
                main(["--cwd", cwd], PROJECT_ROOT, review, {
                    environment,
                    loadUserConfiguration: async () => undefined,
                    assertExclusionOverrideUnchanged: () => {},
                }),
            ),
        ),
    );

    for (const [index, outcome] of outcomes.entries()) {
        const invalidConfiguration = invalidConfigurations[index];
        if (invalidConfiguration === undefined) {
            throw new Error("Missing expected API configuration.");
        }

        expect(outcome.status).toBe("ERROR");
        expect(outcome.exitCode).toBe(2);
        if (outcome.status !== "ERROR") {
            throw new Error("Expected API configuration to fail.");
        }
        expect(outcome.message).toBe(invalidConfiguration.expectedMessage);
        if (invalidConfiguration.secret) {
            expect(outcome.message).not.toContain(invalidConfiguration.secret);
        }
    }
    expect(reviewCalls).toBe(0);
});

test("CLI test runners remove inherited API credentials", () => {
    expect(
        withoutApiCredentials({
            PATH: "/usr/bin",
            TYPESAFE_API_KEY: "inherited-default-secret",
            NOULINT_API_URL: "https://inherited.example/",
            NOULINT_API_KEY: "inherited-custom-secret",
        }),
    ).toEqual({ PATH: "/usr/bin" });
});

test("missing, blank, and .env-only API keys fail a required review safely", () => {
    withTemporaryRepository((cwd) => {
        const dotenvKey = "dotenv-key-must-not-be-used";
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        writeFileSync(join(cwd, ".env"), `TYPESAFE_API_KEY=${dotenvKey}\n`);
        runGit(cwd, ["add", "tracked.ts"]);

        for (const environment of [{}, { TYPESAFE_API_KEY: "   " }]) {
            const result = runCli(["--staged", "--cwd", cwd], {
                cwd,
                environment,
            });

            expect(result.status).toBe(2);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain("Missing TYPESAFE_API_KEY");
            expect(result.stderr).not.toContain(dotenvKey);
        }
    });
});

test.each(["--project", "--staged"] as const)(
    "CLI %s exits before resolving API credentials for legacy-only exclusions",
    (mode) => {
        withTemporaryRepository((cwd) => {
            writeFileSync(
                join(cwd, "tracked.ts"),
                "CLI_LEGACY_SOURCE_MARKER\n",
            );
            writeFileSync(
                join(cwd, ".noulint.json"),
                '{"exclude":["tracked.ts"]}\n',
            );
            if (mode === "--staged")
                runGit(cwd, ["add", "tracked.ts", ".noulint.json"]);

            const result = runCli([mode, "--cwd", cwd], { cwd });
            expect(result.status).toBe(2);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain("noulint: Legacy .noulint.json");
            expect(result.stderr).toContain(".noulint/config.toml");
            expect(result.stderr).toContain("No source was sent.");
            expect(result.stderr).not.toContain("TYPESAFE_API_KEY");
            expect(result.stderr).not.toContain("CLI_LEGACY_SOURCE_MARKER");
            expect(result.stderr.includes("Stage the TOML file")).toBe(
                mode === "--staged",
            );
        });
    },
);

test("a missing Git executable produces an actionable error", () => {
    const result = runCli([], {
        environment: { PATH: "/nonexistent/noulint-no-git" },
    });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(
        "noulint: Git is required but was not found in PATH.",
    );
});

test("a nonexistent target path is not misreported as missing Git", () => {
    const parent = mkdtempSync(join(tmpdir(), "noulint-missing-path-test-"));
    const missing = join(parent, "missing");

    try {
        const result = runCli(["--cwd", missing]);

        expect(result.status).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("Target path does not exist:");
        expect(result.stderr).not.toContain("Git is required");
    } finally {
        rmSync(parent, { recursive: true, force: true });
    }
});
