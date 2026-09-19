import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, spyOn, test } from "bun:test";

import { printReviewResult, type ReviewResult } from "../src/review-result.ts";
import { collectReviewInput } from "../src/review-source.ts";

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

const runCli = (args: readonly string[]) =>
    spawnSync(process.execPath, [CLI_PATH, ...args], {
        cwd: PROJECT_ROOT,
        encoding: "utf8",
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
