import { expect, test } from "bun:test";
import {
    closeSync,
    constants,
    fstatSync,
    lstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
    UnsupportedPathAncestorError as CompatibilityUnsupportedPathAncestorError,
    captureAbsoluteFileVersion as compatibilityCaptureAbsoluteFileVersion,
    capturePathIdentity as compatibilityCapturePathIdentity,
    captureRootDirectoryIdentity as compatibilityCaptureRootDirectoryIdentity,
    createSnapshotIdentityCapture as compatibilityCreateSnapshotIdentityCapture,
    createWorkingTreeSnapshotFileReader as compatibilityCreateWorkingTreeSnapshotFileReader,
    readWorkingTreeSnapshotFile as compatibilityReadWorkingTreeSnapshotFile,
} from "@/src/adapters/snapshot/filesystem.ts";
import {
    captureAbsoluteFileVersion,
    capturePathIdentity,
    captureRootDirectoryIdentity,
    readWorkingTreeSnapshotFile,
} from "@/src/adapters/snapshot/node-filesystem.ts";
import {
    createSnapshotIdentityCapture,
    createWorkingTreeSnapshotFileReader,
    UnsupportedPathAncestorError,
} from "@/src/adapters/snapshot/policy.ts";
import {
    identityCaptureFor,
    type PathState,
} from "@/src/adapters/source/path-states.ts";
import {
    assertReviewSnapshotUnchanged,
    collectReviewInput,
} from "@/src/adapters/source.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

type SnapshotFileSystem = Parameters<
    typeof createWorkingTreeSnapshotFileReader
>[0];

const snapshotFileSystem = (
    overrides: Partial<SnapshotFileSystem> = {},
): SnapshotFileSystem => ({
    resolveRoot: (root) => resolve(root),
    lstat: (path) => lstatSync(path, { bigint: true }),
    openNoFollow: (path) =>
        openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW),
    fstat: (descriptor) => fstatSync(descriptor, { bigint: true }),
    read: (descriptor) => readFileSync(descriptor),
    close: closeSync,
    ...overrides,
});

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

test("snapshot filesystem deep exports preserve their previous names", () => {
    expect(compatibilityCaptureAbsoluteFileVersion).toBe(
        captureAbsoluteFileVersion,
    );
    expect(compatibilityCaptureRootDirectoryIdentity).toBe(
        captureRootDirectoryIdentity,
    );
    expect(compatibilityCapturePathIdentity).toBe(capturePathIdentity);
    expect(compatibilityReadWorkingTreeSnapshotFile).toBe(
        readWorkingTreeSnapshotFile,
    );
    expect(compatibilityCreateSnapshotIdentityCapture).toBe(
        createSnapshotIdentityCapture,
    );
    expect(compatibilityCreateWorkingTreeSnapshotFileReader).toBe(
        createWorkingTreeSnapshotFileReader,
    );
    expect(CompatibilityUnsupportedPathAncestorError).toBe(
        UnsupportedPathAncestorError,
    );
});

test("identity capture keeps the first state for duplicate paths", () => {
    const states = [
        { path: "tracked.ts", problem: "unsafe" },
        {
            path: "tracked.ts",
            identity: {
                kind: "git",
                mode: "100644",
                objectId: "a".repeat(40),
                stage: 0,
            },
        },
    ] satisfies PathState[];

    expect(
        identityCaptureFor("working-tree", undefined, states)("tracked.ts"),
    ).toEqual({
        kind: "failed",
        message: "Source path identity could not be captured.",
    });
});

const createClassifiedSourceFixture = (cwd: string) => {
    const sensitiveMarker = "SENSITIVE_TEST_MARKER";
    const generatedMarker = "GENERATED_TEST_MARKER";
    const binaryMarker = Buffer.from([0, 1, 2]);
    writeFileSync(join(cwd, ".gitignore"), "*.secret\n");
    writeFileSync(join(cwd, "private.secret"), sensitiveMarker);
    writeFileSync(join(cwd, "credentials.json"), sensitiveMarker);
    mkdirSync(join(cwd, "dist"));
    writeFileSync(join(cwd, "dist", "bundle.js"), generatedMarker);
    writeFileSync(join(cwd, "binary.dat"), binaryMarker);
    writeFileSync(join(cwd, "visible.ts"), "export const visible = true;\n");
    return { sensitiveMarker, generatedMarker, binaryMarker };
};

const expectSnapshotFileIdentities = (
    files: NonNullable<
        ReturnType<typeof collectCompleteProject>["snapshot"]
    >["files"],
) => {
    for (const file of files) {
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
};

const expectSourceClassifications = (
    snapshot: NonNullable<
        ReturnType<typeof collectCompleteProject>["snapshot"]
    >,
) => {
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
};

test("complete snapshots classify ignored, sensitive, generated, binary, and included paths", () => {
    withTemporaryRepository((cwd) => {
        const { sensitiveMarker, generatedMarker, binaryMarker } =
            createClassifiedSourceFixture(cwd);

        const input = collectCompleteProject(cwd);
        const snapshot = input.snapshot;
        if (snapshot === undefined) {
            throw new Error("Expected complete source snapshot metadata.");
        }
        expectSourceClassifications(snapshot);
        expectSnapshotFileIdentities(snapshot.files);
        expect(
            input.sourceContext
                .map(({ path }) => path)
                .toSorted((left, right) => left.localeCompare(right)),
        ).toEqual([".gitignore", "tracked.ts", "visible.ts"]);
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

test("read-time parent mutation fails closed and closes its descriptor", () => {
    withTemporaryRepository((cwd) => {
        const directory = join(cwd, "nested");
        const path = join(directory, "tracked.ts");
        mkdirSync(directory);
        writeFileSync(path, "export const tracked = true;\n");
        const expectedIdentity = capturePathIdentity(cwd, "nested/tracked.ts");
        let closeCount = 0;
        const read = createWorkingTreeSnapshotFileReader(
            snapshotFileSystem({
                read: (descriptor) => {
                    const content = readFileSync(descriptor);
                    renameSync(directory, join(cwd, "nested-held"));
                    mkdirSync(directory);
                    writeFileSync(path, "export const replacement = true;\n");
                    return content;
                },
                close: (descriptor) => {
                    closeCount += 1;
                    closeSync(descriptor);
                },
            }),
        );

        expect(read("nested/tracked.ts", cwd, expectedIdentity)).toEqual({
            kind: "read-error",
            message: "Source changed while being collected.",
        });
        expect(closeCount).toBe(1);
    });
});

test("descriptor mismatch before reading fails closed and closes the descriptor", () => {
    withTemporaryRepository((cwd) => {
        const path = join(cwd, "tracked.ts");
        const expectedIdentity = capturePathIdentity(cwd, "tracked.ts");
        let readCount = 0;
        let closeCount = 0;
        const read = createWorkingTreeSnapshotFileReader(
            snapshotFileSystem({
                openNoFollow: (filePath) => {
                    const descriptor = openSync(
                        filePath,
                        constants.O_RDONLY | constants.O_NOFOLLOW,
                    );
                    writeFileSync(path, "export const replacement = true;\n");
                    return descriptor;
                },
                read: (descriptor) => {
                    readCount += 1;
                    return readFileSync(descriptor);
                },
                close: (descriptor) => {
                    closeCount += 1;
                    closeSync(descriptor);
                },
            }),
        );

        expect(read("tracked.ts", cwd, expectedIdentity)).toEqual({
            kind: "read-error",
            message: "Source changed while being collected.",
        });
        expect(readCount).toBe(0);
        expect(closeCount).toBe(1);
    });
});

test("snapshot reader resolves its root once and uses the absolute root throughout", () => {
    withTemporaryRepository((cwd) => {
        const expectedIdentity = capturePathIdentity(cwd, "tracked.ts");
        const resolvedRoots: string[] = [];
        const read = createWorkingTreeSnapshotFileReader(
            snapshotFileSystem({
                resolveRoot: (root) => {
                    resolvedRoots.push(root);
                    return cwd;
                },
            }),
        );

        expect(
            read("tracked.ts", "relative-repository", expectedIdentity),
        ).toEqual({
            kind: "content",
            content: Buffer.from("export const tracked = 1;\n"),
            identity: expectedIdentity,
        });
        expect(resolvedRoots).toEqual(["relative-repository"]);
    });
});

test("snapshot reader rejects a root resolver that does not return an absolute path", () => {
    const read = createWorkingTreeSnapshotFileReader(
        snapshotFileSystem({ resolveRoot: () => "relative/repository" }),
    );

    expect(read("tracked.ts", "/repo")).toEqual({
        kind: "read-error",
        message: "Snapshot root must resolve to an absolute path.",
    });
});

test("source-changed read errors cannot be mutated to affect later reads", () => {
    withTemporaryRepository((cwd) => {
        const expectedIdentity = capturePathIdentity(cwd, "tracked.ts");
        writeFileSync(
            join(cwd, "tracked.ts"),
            "export const changed = true;\n",
        );

        const first = readWorkingTreeSnapshotFile(
            "tracked.ts",
            cwd,
            expectedIdentity,
        );

        expect(first).toEqual({
            kind: "read-error",
            message: "Source changed while being collected.",
        });
        expect(Reflect.set(first, "message", "caller mutation")).toBe(false);
        expect(
            readWorkingTreeSnapshotFile("tracked.ts", cwd, expectedIdentity),
        ).toEqual({
            kind: "read-error",
            message: "Source changed while being collected.",
        });
    });
});
