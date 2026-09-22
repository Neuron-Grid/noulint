import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { collectReviewInput } from "../src/review-source.ts";
import {
    runGit,
    withTemporaryRepository,
} from "./git-test-helpers.ts";

test("diff input is exactly the output of git diff", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        writeFileSync(
            join(cwd, "untracked.ts"),
            "export const untracked = true;\n",
        );

        const expectedDiff = execFileSync("git", ["diff"], {
            cwd,
            encoding: "utf8",
        });
        const input = collectReviewInput(cwd, "diff");

        expect(input.changedPaths).toEqual(["tracked.ts"]);
        expect(input.reviewablePaths).toEqual(["tracked.ts"]);
        expect(input.diff).toBe(expectedDiff);
        expect(input.diff).not.toContain("untracked");
        expect(input.sourceContext).toEqual([
            {
                path: "tracked.ts",
                content: "export const tracked = 2;\n",
                truncated: false,
            },
        ]);
    });
});

test("staged input is exactly the output of git diff --cached", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        runGit(cwd, ["add", "tracked.ts"]);

        const expectedDiff = execFileSync("git", ["diff", "--cached"], {
            cwd,
            encoding: "utf8",
        });
        const input = collectReviewInput(cwd, "staged");

        expect(input.diff).toBe(expectedDiff);
    });
});

test("deletion-only diff remains reviewable without source context", () => {
    withTemporaryRepository((cwd) => {
        rmSync(join(cwd, "tracked.ts"));

        const expectedDiff = execFileSync("git", ["diff"], {
            cwd,
            encoding: "utf8",
        });
        const input = collectReviewInput(cwd, "diff");

        expect(input.changedPaths).toEqual(["tracked.ts"]);
        expect(input.reviewablePaths).toEqual([]);
        expect(input.sourceContext).toEqual([]);
        expect(input.diff).toBe(expectedDiff);
    });
});

test("project input excludes tracked files deleted from the working tree", () => {
    withTemporaryRepository((cwd) => {
        rmSync(join(cwd, "tracked.ts"));
        writeFileSync(join(cwd, "remaining.ts"), "export const remaining = true;\n");

        const input = collectReviewInput(cwd, "project");

        expect(input.changedPaths).toEqual(["remaining.ts"]);
        expect(input.reviewablePaths).toEqual(["remaining.ts"]);
        expect(input.sourceContext).toEqual([
            {
                path: "remaining.ts",
                content: "export const remaining = true;\n",
                truncated: false,
            },
        ]);
    });
});

test("project input includes all reviewable source without diff context limits", () => {
    withTemporaryRepository((cwd) => {
        const largeSource = `export const value = "${"x".repeat(130 * 1024)}";\n`;

        mkdirSync(join(cwd, "dist"));
        mkdirSync(join(cwd, "secrets"));
        writeFileSync(join(cwd, "large.ts"), largeSource);
        writeFileSync(
            join(cwd, "untracked.ts"),
            "export const untracked = true;\n",
        );
        writeFileSync(join(cwd, "credentials.json"), '{"token":"secret"}\n');
        writeFileSync(join(cwd, ".npmrc"), "//registry/:_authToken=secret\n");
        writeFileSync(join(cwd, "secrets", "token.ts"), "export default 'secret';\n");
        writeFileSync(join(cwd, "dist", "generated.js"), "generated();\n");
        writeFileSync(join(cwd, "binary.dat"), Buffer.from([0, 1, 2]));

        const input = collectReviewInput(cwd, "project");
        const sourceByPath = new Map(
            input.sourceContext.map((file) => [file.path, file]),
        );

        expect(input.diff).toBe("");
        expect(input.reviewablePaths).toContain("tracked.ts");
        expect(input.reviewablePaths).toContain("untracked.ts");
        expect(sourceByPath.get("large.ts")).toEqual({
            path: "large.ts",
            content: largeSource,
            truncated: false,
        });
        expect(input.skippedSensitive).toContain("credentials.json");
        expect(input.skippedSensitive).toContain(".npmrc");
        expect(input.skippedSensitive).toContain("secrets/token.ts");
        expect(input.skippedGenerated).toContain("dist/generated.js");
        expect(input.skippedGenerated).toContain("binary.dat");
    });
});

test("review input collection does not modify files, staged contents, or the index", () => {
    withTemporaryRepository((cwd) => {
        const trackedPath = join(cwd, "tracked.ts");
        const untrackedPath = join(cwd, "untracked.ts");
        const indexPath = join(cwd, ".git", "index");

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
        collectReviewInput(cwd, "diff");
        collectReviewInput(cwd, "project");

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

