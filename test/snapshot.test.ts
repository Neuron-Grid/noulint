import { expect, test } from "bun:test";
import {
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";

import {
    assertReviewSnapshotUnchanged,
    collectReviewInput,
} from "@/src/review/source.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const collectCompleteProject = (cwd: string) => {
    const input = collectReviewInput(cwd, "project", { completeContext: true });
    if (input.snapshot === undefined) {
        throw new Error("Expected complete source snapshot metadata.");
    }
    return input;
};

const expectSnapshotChange = (mutate: (cwd: string) => void) =>
    withTemporaryRepository((cwd) => {
        const before = collectCompleteProject(cwd);
        mutate(cwd);
        const after = collectCompleteProject(cwd);
        expect(() => assertReviewSnapshotUnchanged(before, after)).toThrow(
            /Review source snapshot changed/,
        );
    });

test("complete snapshots classify ignored, sensitive, generated, binary, and included paths", () => {
    withTemporaryRepository((cwd) => {
        const sensitiveMarker = "SENSITIVE_TEST_MARKER";
        const generatedMarker = "GENERATED_TEST_MARKER";
        const binaryMarker = Buffer.from([0, 1, 2]);
        writeFileSync(join(cwd, ".gitignore"), "*.secret\n");
        writeFileSync(join(cwd, "private.secret"), sensitiveMarker);
        writeFileSync(join(cwd, "credentials.json"), sensitiveMarker);
        mkdirSync(join(cwd, "dist"));
        writeFileSync(join(cwd, "dist", "bundle.js"), generatedMarker);
        writeFileSync(join(cwd, "binary.dat"), binaryMarker);
        writeFileSync(
            join(cwd, "visible.ts"),
            "export const visible = true;\n",
        );

        const input = collectCompleteProject(cwd);
        const snapshot = input.snapshot;
        if (snapshot === undefined) {
            throw new Error("Expected complete source snapshot metadata.");
        }
        const reasons = new Map(
            snapshot.exclusions.map(({ path, reason }) => [path, reason]),
        );

        expect(snapshot.expectedSources).toEqual([
            ".gitignore",
            "binary.dat",
            "credentials.json",
            "dist/bundle.js",
            "private.secret",
            "tracked.ts",
            "visible.ts",
        ]);
        expect(reasons).toEqual(
            new Map([
                ["private.secret", "gitignore"],
                ["credentials.json", "sensitive"],
                ["dist/bundle.js", "generated"],
                ["binary.dat", "binary"],
            ]),
        );
        expect(
            snapshot.exclusions.find(({ path }) => path === "private.secret")
                ?.policy,
        ).toEqual({ source: ".gitignore", line: 1, pattern: "*.secret" });
        for (const file of snapshot.files) {
            expect(file.contentHash).toMatch(/^[0-9a-f]{64}$/);
            if (file.identity.kind !== "filesystem") {
                throw new Error("Expected worktree file identity metadata.");
            }
            for (const value of [
                file.identity.ino,
                file.identity.size,
                file.identity.mtimeNs,
                file.identity.ctimeNs,
            ]) {
                expect(value).toMatch(/^\d+$/);
            }
        }
        expect(input.sourceContext.map(({ path }) => path).toSorted()).toEqual([
            ".gitignore",
            "tracked.ts",
            "visible.ts",
        ]);
        expect({
            containsSensitive: JSON.stringify(input.sourceContext).includes(
                sensitiveMarker,
            ),
            containsGenerated: JSON.stringify(input.sourceContext).includes(
                generatedMarker,
            ),
            containsBinary: JSON.stringify(input.sourceContext).includes(
                binaryMarker.toString(),
            ),
            inputFrozen: Object.isFrozen(input),
            expectedSourcesFrozen: Object.isFrozen(snapshot.expectedSources),
        }).toEqual({
            containsSensitive: false,
            containsGenerated: false,
            containsBinary: false,
            inputFrozen: true,
            expectedSourcesFrozen: true,
        });
        expect(() => assertReviewSnapshotUnchanged(input, input)).not.toThrow();
    });
});

test("complete staged snapshots read immutable indexed blobs and record mode", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const staged = true;\n");
        runGit(cwd, ["add", "tracked.ts"]);
        writeFileSync(
            join(cwd, "tracked.ts"),
            "export const worktree = true;\n",
        );

        const input = collectReviewInput(cwd, "staged", {
            completeContext: true,
        });
        const file = input.snapshot?.files.find(
            ({ path }) => path === "tracked.ts",
        );

        expect(
            input.sourceContext.find(({ path }) => path === "tracked.ts")
                ?.content,
        ).toBe("export const staged = true;\n");
        expect(input.snapshot?.indexTreeHash).toMatch(/^[0-9a-f]{64}$/);
        expect(file?.identity).toMatchObject({
            kind: "git",
            mode: "100644",
            stage: 0,
        });
    });
});

test("working-tree and staged symlinks are classified as unsupported without reading targets", () => {
    withTemporaryRepository((cwd) => {
        const target = join(dirname(cwd), `${basename(cwd)}-outside-target.ts`);
        const workingLink = join(cwd, "working-link.ts");
        const stagedLink = join(cwd, "staged-link.ts");
        writeFileSync(target, "TARGET_CONTENT_MUST_NOT_BE_READ\n");
        try {
            symlinkSync(target, workingLink);
            symlinkSync(relative(cwd, target), stagedLink);
            runGit(cwd, ["add", "staged-link.ts"]);

            const working = collectCompleteProject(cwd);
            const staged = collectReviewInput(cwd, "staged", {
                completeContext: true,
            });

            expect(working.skippedUnsupported).toContainEqual({
                path: "working-link.ts",
                reason: "symbolic-link",
            });
            expect(staged.skippedUnsupported).toContainEqual({
                path: "staged-link.ts",
                reason: "symbolic-link",
            });
            expect(JSON.stringify(working.sourceContext)).not.toContain(
                "TARGET_CONTENT_MUST_NOT_BE_READ",
            );
            expect(JSON.stringify(staged.sourceContext)).not.toContain(
                "TARGET_CONTENT_MUST_NOT_BE_READ",
            );
        } finally {
            rmSync(target, { force: true });
        }
    });
});

test("a changed file before request leaves the collected payload immutable and fails the guard", () => {
    withTemporaryRepository((cwd) => {
        const input = collectCompleteProject(cwd);
        const filePath = join(cwd, "tracked.ts");
        writeFileSync(filePath, "export const changed = true;\n");

        expect(
            input.sourceContext.find(({ path }) => path === "tracked.ts")
                ?.content,
        ).toBe("export const tracked = 1;\n");
        expect(() =>
            assertReviewSnapshotUnchanged(input, collectCompleteProject(cwd)),
        ).toThrow(/Review source snapshot changed/);
    });
});

test("a write-and-restore ABA change is detected even when payload bytes match", () => {
    withTemporaryRepository((cwd) => {
        const input = collectCompleteProject(cwd);
        const filePath = join(cwd, "tracked.ts");
        const heldPath = join(cwd, "tracked.held");
        const original = readFileSync(filePath);
        renameSync(filePath, heldPath);
        writeFileSync(filePath, original);
        rmSync(heldPath);
        const current = collectCompleteProject(cwd);

        expect(
            current.sourceContext.find(({ path }) => path === "tracked.ts")
                ?.content,
        ).toBe(
            input.sourceContext.find(({ path }) => path === "tracked.ts")
                ?.content,
        );
        expect(current.snapshot?.files[0]?.identity).not.toEqual(
            input.snapshot?.files[0]?.identity,
        );
        expect(() => assertReviewSnapshotUnchanged(input, current)).toThrow(
            /Review source snapshot changed/,
        );
    });
});

test("addition, deletion, and rename before request change the captured membership", () => {
    expectSnapshotChange((cwd) => {
        writeFileSync(join(cwd, "added.ts"), "export const added = true;\n");
    });
    expectSnapshotChange((cwd) => {
        rmSync(join(cwd, "tracked.ts"));
    });
    expectSnapshotChange((cwd) => {
        renameSync(join(cwd, "tracked.ts"), join(cwd, "renamed.ts"));
    });
});
