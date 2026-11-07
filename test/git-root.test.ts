import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectReviewInput } from "@/src/adapters/source.ts";
import { main } from "@/src/cli/cli.ts";
import { createCliRunner } from "@/test/cli-test-helpers.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const runCli = createCliRunner({
    environment: { PATH: process.env["PATH"] ?? "" },
    executable: process.execPath,
    projectRoot: PROJECT_ROOT,
});
const MODES = [[], ["--staged"], ["--project"], ["--working-tree"]] as const;
const expectRepositoryOverrideRejected = (
    result: ReturnType<typeof runCli>,
    overrideValue: string,
) => {
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
        "Git repository-local environment overrides are not supported; unset them before running Noulint.",
    );
    expect(result.stderr).not.toContain(overrideValue);
};

test("every review mode rejects a directory outside a Git repository", () => {
    const cwd = mkdtempSync(join(tmpdir(), "noulint-no-git-test-"));

    try {
        for (const mode of MODES) {
            const result = runCli([...mode, "--cwd", cwd], {
                environment: { LC_ALL: "C" },
            });

            expect(result.status).toBe(2);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain("not a git repository");
        }
        for (const source of [
            "diff",
            "staged",
            "project",
            "working-tree",
        ] as const) {
            expect(() => collectReviewInput(cwd, source)).toThrow();
        }
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
});

test("Git repository-local environment overrides are rejected", () => {
    withTemporaryRepository((cwd) => {
        withTemporaryRepository((otherRepository) => {
            for (const mode of MODES) {
                const result = runCli([...mode, "--cwd", cwd], {
                    environment: {
                        GIT_DIR: join(otherRepository, ".git"),
                        GIT_WORK_TREE: cwd,
                    },
                });

                expectRepositoryOverrideRejected(
                    result,
                    join(otherRepository, ".git"),
                );
            }

            const indexResult = runCli(["--project", "--cwd", cwd], {
                environment: {
                    GIT_INDEX_FILE: join(otherRepository, ".git", "index"),
                },
            });

            expectRepositoryOverrideRejected(
                indexResult,
                join(otherRepository, ".git", "index"),
            );
        });
    });
});

test("subdirectory targets resolve to the existing repository root in every mode", async () => {
    const roots: string[] = [];
    const outcomes = await withTemporaryRepository((cwd) => {
        const nested = join(cwd, "nested", "child");
        mkdirSync(nested, { recursive: true });

        return Promise.all(
            MODES.map((mode) =>
                main(
                    [...mode, "--cwd", nested],
                    PROJECT_ROOT,
                    async (options) => {
                        roots.push(options.cwd);
                        expect(realpathSync(options.cwd)).toBe(
                            realpathSync(cwd),
                        );
                        return { status: "PASS", exitCode: 0 };
                    },
                    { environment: {} },
                ),
            ),
        );
    });

    expect(roots).toHaveLength(4);
    expect(outcomes.map((outcome) => outcome.exitCode)).toEqual([0, 0, 0, 0]);
});

test("Git worktrees with a .git file remain valid review roots", () => {
    withTemporaryRepository((cwd) => {
        const worktree = join(cwd, "linked-worktree");
        runGit(cwd, ["worktree", "add", "--detach", worktree, "HEAD"]);

        const input = collectReviewInput(worktree, "project");

        expect(input.reviewablePaths).toEqual(["tracked.ts"]);
        expect(input.sourceContext).toEqual([
            {
                path: "tracked.ts",
                content: "export const tracked = 1;\n",
                truncated: false,
            },
        ]);
        expect(runCli(["--cwd", worktree]).status).toBe(0);
    });
});
