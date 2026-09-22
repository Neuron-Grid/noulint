import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import packageMetadata from "../package.json" with { type: "json" };
import { main } from "../src/cli.ts";
import { createCliRunner } from "./cli-test-helpers.ts";
import {
    runGit,
    withTemporaryRepository,
} from "./git-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const runCli = createCliRunner({
    environment: process.env,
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
            [["--cwd"], "plumbline: --cwd requires a path."],
            [
                [cwd, "--cwd", cwd],
                "plumbline: Specify the target repository only once.",
            ],
            [["--unknown"], "plumbline: Unknown option: --unknown"],
            [
                ["--project", "--staged"],
                "plumbline: Specify only one review mode.",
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
                    ),
            ),
        ),
    );

    expect(outcomes.every((outcome) => outcome.exitCode === 0)).toBe(true);
    expect(receivedSources).toEqual(["diff", "staged", "project", "diff"]);
});

test("help and version succeed without Git, an API key, or .env loading", () => {
    const cwd = mkdtempSync(join(tmpdir(), "plumbline-cli-test-"));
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
        expect(help.stderr).toBe("");

        const version = runCli(["--version"], {
            cwd,
            environment: { PATH: "" },
        });
        expect(version.status).toBe(0);
        expect(version.stdout.trim()).toBe(
            `plumbline ${packageMetadata.version}`,
        );
        expect(version.stdout).not.toContain(dotenvKey);
        expect(version.stderr).toBe("");
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
});

test("CLI reads and trims TYPESAFE_API_KEY from the process environment", async () => {
    let receivedApiKey: string | undefined;
    const environment = { TYPESAFE_API_KEY: "  test-api-key  " };
    const outcome = await withTemporaryRepository((cwd) =>
        main(
            ["--cwd", cwd],
            PROJECT_ROOT,
            async (options) => {
                receivedApiKey = options.apiKey;
                return { status: "PASS", exitCode: 0 };
            },
            environment,
        ),
    );

    expect(outcome.exitCode).toBe(0);
    expect(receivedApiKey).toBe("test-api-key");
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

test("a missing Git executable produces an actionable error", () => {
    const result = runCli([], {
        environment: { PATH: "/nonexistent/plumbline-no-git" },
    });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(
        "plumbline: Git is required but was not found in PATH.",
    );
});

test("a nonexistent target path is not misreported as missing Git", () => {
    const parent = mkdtempSync(join(tmpdir(), "plumbline-missing-path-test-"));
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

