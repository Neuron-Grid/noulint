import { expect, spyOn, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import packageMetadata from "../package.json" with { type: "json" };
import { main } from "../src/cli.ts";
import { runReviewRequest } from "../src/review-request.ts";
import { printReviewResult, type ReviewResult } from "../src/review-result.ts";
import { collectReviewInput, type ReviewInput } from "../src/review-source.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const CLI_PATH = join(PROJECT_ROOT, "src", "cli.ts");

const runGit = (cwd: string, args: readonly string[]): void => {
    execFileSync("git", [...args], { cwd, stdio: "pipe" });
};

const withTemporaryRepository = <T>(run: (cwd: string) => T): T => {
    const cwd = mkdtempSync(join(tmpdir(), "plumbline-test-"));

    try {
        runGit(cwd, ["init", "--quiet"]);
        runGit(cwd, ["config", "user.email", "plumbline@example.invalid"]);
        runGit(cwd, ["config", "user.name", "Plumbline Test"]);
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 1;\n");
        runGit(cwd, ["add", "tracked.ts"]);
        runGit(cwd, [
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--quiet",
            "-m",
            "initial",
        ]);

        return run(cwd);
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
};

const cleanEnvironment = (): NodeJS.ProcessEnv => {
    const environment = { ...process.env };

    delete environment.TYPESAFE_API_KEY;

    return environment;
};

const runCli = (
    args: readonly string[],
    options: {
        cwd?: string;
        environment?: NodeJS.ProcessEnv;
    } = {},
) =>
    spawnSync(process.execPath, ["--no-env-file", CLI_PATH, ...args], {
        cwd: options.cwd ?? PROJECT_ROOT,
        encoding: "utf8",
        env: {
            ...cleanEnvironment(),
            ...options.environment,
        },
    });

const REVIEW_INPUT: ReviewInput = {
    source: "staged",
    labels: {
        change: "staged",
        noChanges: "No staged changes.",
        noReviewableChanges: "No reviewable staged source changes.",
        noDiff: "No reviewable staged diff.",
    },
    changedPaths: ["tracked.ts"],
    reviewablePaths: ["tracked.ts"],
    diff: "diff --git a/tracked.ts b/tracked.ts\n+export const value = 2;\n",
    sourceContext: [
        {
            path: "tracked.ts",
            content: "export const value = 2;\n",
            truncated: false,
        },
    ],
    skippedSensitive: [],
    skippedGenerated: [],
};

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
            expect(result.stdout.trim()).toBe("No staged changes.");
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
        ] as const) {
            const result = runCli(args);

            expect(result.status).toBe(2);
            expect(result.stderr.trim()).toBe(message);
        }
    });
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
    const previousApiKey = process.env.TYPESAFE_API_KEY;
    let receivedApiKey: string | undefined;

    try {
        process.env.TYPESAFE_API_KEY = "  test-api-key  ";

        const outcome = await withTemporaryRepository((cwd) =>
            main(["--cwd", cwd], PROJECT_ROOT, async (options) => {
                receivedApiKey = options.apiKey;
                return { status: "PASS", exitCode: 0 };
            }),
        );

        expect(outcome.exitCode).toBe(0);
        expect(receivedApiKey).toBe("test-api-key");
    } finally {
        if (previousApiKey === undefined) {
            delete process.env.TYPESAFE_API_KEY;
        } else {
            process.env.TYPESAFE_API_KEY = previousApiKey;
        }
    }
});

test("missing, blank, and .env-only API keys fail a required review safely", () => {
    withTemporaryRepository((cwd) => {
        const dotenvKey = "dotenv-key-must-not-be-used";
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        writeFileSync(join(cwd, ".env"), `TYPESAFE_API_KEY=${dotenvKey}\n`);
        runGit(cwd, ["add", "tracked.ts"]);

        for (const environment of [{}, { TYPESAFE_API_KEY: "   " }]) {
            const result = runCli(["--cwd", cwd], {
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

test("working-tree input includes tracked and untracked diffs", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        writeFileSync(
            join(cwd, "untracked.ts"),
            "export const untracked = true;\n",
        );

        const input = collectReviewInput(cwd, "working-tree");

        expect(input.changedPaths).toEqual(["tracked.ts", "untracked.ts"]);
        expect(input.reviewablePaths).toEqual(["tracked.ts", "untracked.ts"]);
        expect(input.diff).toContain("+export const tracked = 2;");
        expect(input.diff).toContain("+export const untracked = true;");
        expect(input.sourceContext).toEqual([
            {
                path: "tracked.ts",
                content: "export const tracked = 2;\n",
                truncated: false,
            },
            {
                path: "untracked.ts",
                content: "export const untracked = true;\n",
                truncated: false,
            },
        ]);
    });
});

test("root-level generated directories are excluded from review content", () => {
    withTemporaryRepository((cwd) => {
        mkdirSync(join(cwd, "dist"));
        writeFileSync(join(cwd, "dist", "generated.js"), "generated();\n");
        runGit(cwd, ["add", "--force", "dist/generated.js"]);

        const input = collectReviewInput(cwd, "working-tree");

        expect(input.changedPaths).toContain("dist/generated.js");
        expect(input.reviewablePaths).not.toContain("dist/generated.js");
        expect(input.skippedGenerated).toContain("dist/generated.js");
        expect(input.diff).not.toContain("generated();");
    });
});

test("review input collection does not modify files, staged contents, or the index", () => {
    withTemporaryRepository((cwd) => {
        const trackedPath = join(cwd, "tracked.ts");
        const untrackedPath = join(cwd, "untracked.ts");
        const indexPath = join(cwd, ".git", "index");

        writeFileSync(join(cwd, ".gitattributes"), "*.ts diff=must-not-run\n");
        runGit(cwd, ["add", ".gitattributes"]);
        runGit(cwd, [
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--quiet",
            "-m",
            "add attributes",
        ]);
        runGit(cwd, [
            "config",
            "diff.must-not-run.textconv",
            "plumbline-textconv-must-not-run",
        ]);

        writeFileSync(trackedPath, "export const tracked = 2;\n");
        runGit(cwd, ["add", "tracked.ts"]);
        writeFileSync(trackedPath, "export const tracked = 3;\n");
        writeFileSync(untrackedPath, "export const untracked = true;\n");

        const before = {
            status: execFileSync("git", ["status", "--porcelain=v1", "-z"], {
                cwd,
            }),
            staged: execFileSync("git", ["show", ":tracked.ts"], { cwd }),
            index: readFileSync(indexPath),
            tracked: readFileSync(trackedPath),
            untracked: readFileSync(untrackedPath),
        };

        collectReviewInput(cwd, "staged");
        collectReviewInput(cwd, "working-tree");

        const after = {
            status: execFileSync("git", ["status", "--porcelain=v1", "-z"], {
                cwd,
            }),
            staged: execFileSync("git", ["show", ":tracked.ts"], { cwd }),
            index: readFileSync(indexPath),
            tracked: readFileSync(trackedPath),
            untracked: readFileSync(untrackedPath),
        };

        for (const key of Object.keys(before) as Array<keyof typeof before>) {
            expect(after[key].equals(before[key])).toBe(true);
        }
    });
});

test("mocked TypeSafe responses map to exit codes 0, 1, and 2", async () => {
    const apiKey = "test-api-key-not-a-secret";
    const authorizationHeaders: string[] = [];
    const requestUrls: string[] = [];
    const requestModels: string[] = [];
    const output: string[] = [];
    const previousBaseUrl = process.env.TYPESAFE_BASE_URL;
    const previousModel = process.env.TYPESAFE_DEFAULT_MODEL;
    const log = spyOn(console, "log").mockImplementation((message) => {
        output.push(String(message));
    });
    const warn = spyOn(console, "warn").mockImplementation((message) => {
        output.push(String(message));
    });
    const error = spyOn(console, "error").mockImplementation((message) => {
        output.push(String(message));
    });
    const response =
        (probability: number) =>
        async (input: string, init?: RequestInit): Promise<Response> => {
            authorizationHeaders.push(
                new Headers(init?.headers).get("authorization") ?? "",
            );
            requestUrls.push(input);
            requestModels.push(
                (JSON.parse(String(init?.body)) as { model: string }).model,
            );
            return Response.json({
                answers: { TEST_RULE: { noul: probability } },
                model: "mock-model",
                usage: { input_tokens: 1, output_tokens: 1 },
            });
        };

    try {
        process.env.TYPESAFE_BASE_URL = "https://example.invalid";
        process.env.TYPESAFE_DEFAULT_MODEL = "untrusted-model";

        const pass = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey: `  ${apiKey}  `,
            fetch: response(0.1),
        });
        const block = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey,
            fetch: response(0.95),
        });
        const failed = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey,
            fetch: async () =>
                Response.json(
                    { error: `request rejected for ${apiKey}` },
                    { status: 400 },
                ),
        });

        expect(pass.exitCode).toBe(0);
        expect(block.exitCode).toBe(1);
        expect(failed.exitCode).toBe(2);
        expect(authorizationHeaders).toEqual([
            `Bearer ${apiKey}`,
            `Bearer ${apiKey}`,
        ]);
        expect(requestUrls).toEqual([
            "https://api.typesafe.ai/v1/systemone",
            "https://api.typesafe.ai/v1/systemone",
        ]);
        expect(requestModels).toEqual(["jev-latest", "jev-latest"]);
        expect(JSON.stringify(failed)).not.toContain(apiKey);
        expect(output.join("\n")).not.toContain(apiKey);
    } finally {
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();

        if (previousBaseUrl === undefined) {
            delete process.env.TYPESAFE_BASE_URL;
        } else {
            process.env.TYPESAFE_BASE_URL = previousBaseUrl;
        }

        if (previousModel === undefined) {
            delete process.env.TYPESAFE_DEFAULT_MODEL;
        } else {
            process.env.TYPESAFE_DEFAULT_MODEL = previousModel;
        }
    }
});

test("review output remains sorted and preserves status channels", () => {
    const output: Array<{ channel: string; message: string }> = [];
    const log = spyOn(console, "log").mockImplementation((message) => {
        output.push({ channel: "log", message: String(message) });
    });
    const warn = spyOn(console, "warn").mockImplementation((message) => {
        output.push({ channel: "warn", message: String(message) });
    });
    const error = spyOn(console, "error").mockImplementation((message) => {
        output.push({ channel: "error", message: String(message) });
    });
    const result: ReviewResult = {
        answers: {
            PASS_RULE: { noul: 0.2 },
            BLOCK_RULE: { noul: 0.95 },
            UNCERTAIN_RULE: { noul: 0.5 },
            WARN_RULE: { noul: 0.8 },
        },
        model: "test-model",
        usage: {
            input_tokens: 10,
            output_tokens: 20,
        },
    };

    try {
        expect(printReviewResult(result)).toEqual({
            status: "BLOCK",
            exitCode: 1,
        });
    } finally {
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
    }

    expect(output).toEqual([
        { channel: "error", message: "BLOCK     BLOCK_RULE: 0.950" },
        { channel: "warn", message: "WARN      WARN_RULE: 0.800" },
        { channel: "warn", message: "UNCERTAIN UNCERTAIN_RULE: 0.500" },
        { channel: "log", message: "PASS      PASS_RULE: 0.200" },
        { channel: "log", message: "Model: test-model" },
        { channel: "log", message: "Tokens: input=10, output=20" },
    ]);
});
