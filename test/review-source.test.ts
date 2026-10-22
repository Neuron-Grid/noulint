import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
    mkdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { buildSourceContext } from "@/src/adapters/files.ts";
import { collectUnanchoredDiffPaths } from "@/src/adapters/source/git.ts";
import { sourceStrategies } from "@/src/adapters/source/strategies.ts";
import { collectReviewInput } from "@/src/adapters/source.ts";
import { buildLocationCandidates } from "@/src/audit/locations.ts";
import { runReview } from "@/src/review/review.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

test("source strategies reject changes to shared collection policy", () => {
    const project = sourceStrategies.project;
    const diff = sourceStrategies.diff;
    const limits = diff.sourceContextLimits;
    if (limits === null) throw new Error("Missing diff context limits.");
    const readDiff = diff.readDiff;
    const changeLabel = diff.labels.change;
    const maxFileBytes = limits.maxFileBytes;
    try {
        expect(Reflect.set(sourceStrategies, "project", diff)).toBe(false);
        expect(Reflect.set(diff, "readDiff", () => "changed diff")).toBe(false);
        expect(Reflect.set(diff.labels, "change", "changed label")).toBe(false);
        expect(Reflect.set(limits, "maxFileBytes", 1)).toBe(false);
    } finally {
        Reflect.set(sourceStrategies, "project", project);
        Reflect.set(diff, "readDiff", readDiff);
        Reflect.set(diff.labels, "change", changeLabel);
        Reflect.set(limits, "maxFileBytes", maxFileBytes);
    }
});

test("collected labels are independent of shared policy and later snapshots", () => {
    withTemporaryRepository((cwd) => {
        const first = collectReviewInput(cwd, "project");
        first.labels.change = "first custom label";
        const second = collectReviewInput(cwd, "project", {
            completeContext: true,
        });
        expect(second.labels.change).toBe("project");
        first.labels.change = "another custom label";
        expect(first.labels.change).toBe("another custom label");
        expect(second.labels.change).toBe("project");
    });
});

const createCommittedSensitivePath = (cwd: string) => {
    const path = join(cwd, "credentials.json");
    writeFileSync(path, "synthetic sensitive fixture\n");
    runGit(cwd, ["add", "credentials.json"]);
    runGit(cwd, [
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--quiet",
        "-m",
        "add synthetic sensitive fixture",
    ]);
    return path;
};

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

const sensitiveDiffScenarios = [
    {
        name: "unstaged diff edit",
        source: "diff",
        change: (_cwd: string, path: string) =>
            writeFileSync(path, "synthetic sensitive edit\n"),
    },
    {
        name: "staged edit",
        source: "staged",
        change: (cwd: string, path: string) => {
            writeFileSync(path, "synthetic sensitive edit\n");
            runGit(cwd, ["add", "credentials.json"]);
        },
    },
    {
        name: "working-tree deletion",
        source: "working-tree",
        change: (_cwd: string, path: string) => rmSync(path),
    },
    {
        name: "staged rename from a sensitive path",
        source: "staged",
        change: (cwd: string, path: string) => {
            renameSync(path, join(cwd, "renamed.json"));
            runGit(cwd, ["add", "--all"]);
        },
    },
] as const;

for (const scenario of sensitiveDiffScenarios) {
    test(`rejects ${scenario.name} before collecting sensitive diff content`, () => {
        withTemporaryRepository((cwd) => {
            const path = createCommittedSensitivePath(cwd);
            scenario.change(cwd, path);

            expect(() => collectReviewInput(cwd, scenario.source)).toThrow(
                "Sensitive paths are present in the review diff; no source was sent. Remove them from the diff or explicitly exclude them with Git ignore rules.",
            );
        });
    });
}

test("project input excludes tracked files deleted from the working tree", () => {
    withTemporaryRepository((cwd) => {
        rmSync(join(cwd, "tracked.ts"));
        writeFileSync(
            join(cwd, "remaining.ts"),
            "export const remaining = true;\n",
        );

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
        writeFileSync(
            join(cwd, "secrets", "token.ts"),
            "export default 'secret';\n",
        );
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

const createIgnoredSourceFixture = (cwd: string) => {
    mkdirSync(join(cwd, "nested"));
    writeFileSync(
        join(cwd, ".gitignore"),
        "tracked.ts\nforced.ts\nuntracked-ignore.ts\ncredentials.json\n",
    );
    writeFileSync(join(cwd, "nested", ".gitignore"), "*.ts\n!keep.ts\n");
    const ignoredPaths = [
        "tracked.ts",
        "forced.ts",
        "nested/hidden.ts",
        "credentials.json",
    ];
    const allowedPaths = ["public.ts", "nested/keep.ts"];

    for (const path of ignoredPaths) {
        writeFileSync(join(cwd, path), "IGNORED_INDEX_CONTENT\n");
    }
    for (const path of allowedPaths) {
        writeFileSync(join(cwd, path), "export const visible = 2;\n");
    }
    runGit(cwd, ["add", "-f", "--", ...ignoredPaths, ...allowedPaths]);
    for (const path of ignoredPaths) {
        writeFileSync(join(cwd, path), "IGNORED_WORKTREE_CONTENT\n");
    }
    for (const path of allowedPaths) {
        writeFileSync(join(cwd, path), "export const visible = 3;\n");
    }
    writeFileSync(
        join(cwd, "untracked-ignore.ts"),
        "IGNORED_UNTRACKED_CONTENT\n",
    );
    return { ignoredPaths, allowedPaths };
};

const expectIgnoredSourceContentExcluded = (
    input: ReturnType<typeof collectReviewInput>,
    fixture: ReturnType<typeof createIgnoredSourceFixture>,
) => {
    const { ignoredPaths, allowedPaths } = fixture;
    const { source } = input;
    for (const path of [...ignoredPaths, "untracked-ignore.ts"]) {
        expect(input.changedPaths).not.toContain(path);
        expect(input.reviewablePaths).not.toContain(path);
    }
    for (const path of allowedPaths) {
        expect(input.reviewablePaths).toContain(path);
    }
    expect(JSON.stringify(input)).not.toContain("IGNORED_INDEX_CONTENT");
    expect(JSON.stringify(input)).not.toContain("IGNORED_WORKTREE_CONTENT");
    expect(JSON.stringify(input)).not.toContain("IGNORED_UNTRACKED_CONTENT");
    expect(
        input.sourceContext.find((file) => file.path === "public.ts")?.content,
    ).toBe(
        source === "staged"
            ? "export const visible = 2;\n"
            : "export const visible = 3;\n",
    );
};

test("Git ignore rules exclude tracked and untracked content in every source mode", () => {
    withTemporaryRepository((cwd) => {
        const fixture = createIgnoredSourceFixture(cwd);
        for (const source of [
            "diff",
            "staged",
            "project",
            "working-tree",
        ] as const) {
            expectIgnoredSourceContentExcluded(
                collectReviewInput(cwd, source),
                fixture,
            );
        }
    });
});

test("standard Git excludes also apply to tracked project files", () => {
    withTemporaryRepository((cwd) => {
        const globalExcludes = join(cwd, ".git", "test-excludes");
        writeFileSync(globalExcludes, "global-private.ts\n");
        writeFileSync(
            join(cwd, ".git", "info", "exclude"),
            "info-private.ts\n",
        );
        runGit(cwd, ["config", "core.excludesFile", globalExcludes]);
        for (const path of ["global-private.ts", "info-private.ts"]) {
            writeFileSync(join(cwd, path), "IGNORED_STANDARD_CONTENT\n");
            runGit(cwd, ["add", "-f", "--", path]);
        }

        const input = collectReviewInput(cwd, "project");

        expect(input.reviewablePaths).toEqual(["tracked.ts"]);
        expect(JSON.stringify(input)).not.toContain("IGNORED_STANDARD_CONTENT");
    });
});

test("ignored-only diffs do not invoke textconv or require an API key", async () => {
    for (const source of ["diff", "staged", "working-tree"] as const) {
        const outcome = await withTemporaryRepository((cwd) => {
            writeFileSync(join(cwd, ".gitignore"), "tracked.ts\n");
            writeFileSync(
                join(cwd, ".gitattributes"),
                "tracked.ts diff=forbidden\n",
            );
            runGit(cwd, [
                "config",
                "diff.forbidden.textconv",
                "noulint-must-not-read-ignored-content",
            ]);
            writeFileSync(join(cwd, "tracked.ts"), "IGNORED_CONTENT\n");
            if (source === "staged") {
                runGit(cwd, ["add", "-f", "tracked.ts"]);
            }

            const input = collectReviewInput(cwd, source);
            expect(input.changedPaths).toEqual([]);
            expect(input.sourceContext).toEqual([]);
            expect(input.diff).toBe("");
            return runReview({ cwd, source });
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    }
});

test("mixed diffs never invoke a textconv driver for an ignored path", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, ".gitignore"), "tracked.ts\n");
        writeFileSync(
            join(cwd, ".gitattributes"),
            "tracked.ts diff=forbidden\n",
        );
        runGit(cwd, [
            "config",
            "diff.forbidden.textconv",
            "noulint-must-not-read-ignored-content",
        ]);
        writeFileSync(join(cwd, "tracked.ts"), "IGNORED_INDEX_CONTENT\n");
        writeFileSync(join(cwd, "public.ts"), "export const visible = 2;\n");
        runGit(cwd, ["add", "-f", "--", "tracked.ts", "public.ts"]);
        writeFileSync(join(cwd, "tracked.ts"), "IGNORED_WORKTREE_CONTENT\n");
        writeFileSync(join(cwd, "public.ts"), "export const visible = 3;\n");

        for (const source of ["diff", "staged"] as const) {
            const input = collectReviewInput(cwd, source);

            expect(input.changedPaths).toEqual(["public.ts"]);
            expect(input.diff).toContain("export const visible");
            expect(input.diff).not.toContain("IGNORED_");
        }
    });
});

test("a project containing only ignored files needs no API key", async () => {
    const outcome = await withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, ".gitignore"), "*\n");
        const input = collectReviewInput(cwd, "project");

        expect(input.changedPaths).toEqual([]);
        expect(input.sourceContext).toEqual([]);
        return runReview({ cwd, source: "project" });
    });

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
});

test("ignored deletions are excluded even after removal from the index", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, ".gitignore"), "tracked.ts\n");
        rmSync(join(cwd, "tracked.ts"));

        expect(collectReviewInput(cwd, "diff").diff).toBe("");
        runGit(cwd, ["add", "--update"]);
        const staged = collectReviewInput(cwd, "staged");

        expect(staged.changedPaths).toEqual([]);
        expect(staged.sourceContext).toEqual([]);
        expect(staged.diff).toBe("");
    });
});

test("renames check both the old and new path against ignore rules", () => {
    for (const ignored of ["tracked.ts", "renamed.ts"]) {
        withTemporaryRepository((cwd) => {
            writeFileSync(join(cwd, ".gitignore"), `${ignored}\n`);
            renameSync(join(cwd, "tracked.ts"), join(cwd, "renamed.ts"));
            runGit(cwd, ["add", "-f", "--", "tracked.ts", "renamed.ts"]);

            const input = collectReviewInput(cwd, "staged");
            const allowed =
                ignored === "tracked.ts" ? "renamed.ts" : "tracked.ts";

            expect(input.changedPaths).toEqual([allowed]);
            expect(input.diff).toContain(
                `diff --git a/${allowed} b/${allowed}`,
            );
            expect(input.diff).not.toContain(ignored);
            expect(input.diff).not.toContain("rename from");
        });
    }
});

test("an allowed file replaced by a directory cannot include ignored descendants", () => {
    withTemporaryRepository((cwd) => {
        rmSync(join(cwd, "tracked.ts"));
        mkdirSync(join(cwd, "tracked.ts"));
        writeFileSync(join(cwd, ".gitignore"), "/tracked.ts/private.ts\n");
        writeFileSync(
            join(cwd, "tracked.ts", "private.ts"),
            "IGNORED_DESCENDANT_CONTENT\n",
        );
        runGit(cwd, ["add", "-f", "--", "tracked.ts"]);

        const input = collectReviewInput(cwd, "staged");

        expect(input.changedPaths).toEqual(["tracked.ts"]);
        expect(input.diff).toContain("deleted file mode");
        expect(input.diff).not.toContain("private.ts");
        expect(JSON.stringify(input)).not.toContain(
            "IGNORED_DESCENDANT_CONTENT",
        );
    });
});

test("ignored pathspecs are literal and do not exclude similarly named allowed files", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, ".gitignore"),
            "odd*.ts\n!odd1.ts\nspace name.ts\n",
        );
        writeFileSync(join(cwd, "odd[1].ts"), "IGNORED_LITERAL_CONTENT\n");
        writeFileSync(join(cwd, "space name.ts"), "IGNORED_SPACE_CONTENT\n");
        writeFileSync(join(cwd, "odd1.ts"), "export const visible = true;\n");
        runGit(cwd, [
            "add",
            "-f",
            "--",
            "odd[1].ts",
            "odd1.ts",
            "space name.ts",
        ]);

        const input = collectReviewInput(cwd, "staged");

        expect(input.changedPaths).toEqual(["odd1.ts"]);
        expect(input.diff).toContain("export const visible = true;");
        expect(input.diff).not.toContain("IGNORED_");
    });
});

test("details capture textconv provenance without changing the reviewed diff or inventing lines", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, ".gitattributes"),
            "tracked.ts diff=converted\n",
        );
        runGit(cwd, [
            "config",
            "diff.converted.textconv",
            "sed 's/export/converted/g'",
        ]);
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        runGit(cwd, ["add", "tracked.ts"]);
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 3;\n");

        for (const source of ["diff", "staged", "working-tree"] as const) {
            const baseline = collectReviewInput(cwd, source);
            const zero = collectReviewInput(cwd, source, { details: 0 });
            const snapshot = collectReviewInput(cwd, source, {
                details: "all",
            });
            const completeSnapshot = collectReviewInput(cwd, source, {
                completeContext: true,
                details: "all",
            });
            expect(baseline).not.toHaveProperty("unanchoredDiffPaths");
            expect(zero).toEqual(baseline);
            expect(snapshot.unanchoredDiffPaths).toEqual(["tracked.ts"]);
            expect(snapshot.diff).toBe(baseline.diff);
            expect(snapshot.diff).toContain("converted const tracked");
            expect(completeSnapshot.unanchoredDiffPaths).toEqual([]);
            expect(completeSnapshot.diff).toContain("export const tracked");
            expect(completeSnapshot.diff).not.toContain(
                "converted const tracked",
            );
            expect(snapshot.sourceContext).toEqual(baseline.sourceContext);
            expect(buildLocationCandidates(snapshot)).toEqual({
                candidates: [],
                unsupported: true,
            });
        }
    });
});

test("diff anchoring uses the supplied external-driver setting without ambient environment reads", () => {
    withTemporaryRepository((cwd) => {
        const paths = ["tracked.ts"];
        expect(collectUnanchoredDiffPaths(cwd, paths, undefined)).toEqual([]);
        expect(collectUnanchoredDiffPaths(cwd, paths, "true")).toEqual([
            "tracked.ts",
        ]);
        expect(collectUnanchoredDiffPaths(cwd, paths, "")).toEqual([
            "tracked.ts",
        ]);
    });
});

test("an external diff driver is marked unanchorable during initial collection", () => {
    withTemporaryRepository((cwd) => {
        runGit(cwd, ["config", "diff.external", "true"]);
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        const snapshot = collectReviewInput(cwd, "diff", { details: 1 });
        expect(snapshot.unanchoredDiffPaths).toEqual(["tracked.ts"]);
        expect(snapshot.diff).toBe("");
    });
});

test("a caller-supplied GIT_EXTERNAL_DIFF value marks detail diffs unanchored", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        expect(
            collectReviewInput(cwd, "diff", {
                details: 1,
                gitExternalDiff: "true",
            }).unanchoredDiffPaths,
        ).toEqual(["tracked.ts"]);
        expect(
            collectReviewInput(cwd, "diff", {
                completeContext: true,
                details: 1,
                gitExternalDiff: "true",
            }).unanchoredDiffPaths,
        ).toEqual([]);
    });
});

test("detail snapshots retain raw diff mappings without further Git or file reads", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        const snapshot = collectReviewInput(cwd, "diff", { details: 1 });
        expect(snapshot.unanchoredDiffPaths).toEqual([]);
        rmSync(join(cwd, "tracked.ts"));
        rmSync(join(cwd, ".git"), { recursive: true });
        expect(buildLocationCandidates(snapshot)).toEqual({
            candidates: [
                {
                    id: "c1",
                    content:
                        "-export const tracked = 1;\n+export const tracked = 2;",
                    locations: [
                        {
                            path: "tracked.ts",
                            side: "old",
                            startLine: 1,
                            endLine: 1,
                        },
                        {
                            path: "tracked.ts",
                            side: "new",
                            startLine: 1,
                            endLine: 1,
                        },
                    ],
                },
            ],
            unsupported: false,
        });
    });
});

test("files beyond the total context budget are marked truncated, never omitted", () => {
    const file = (path: string, bytes: number) => ({
        path,
        content: Buffer.alloc(bytes, "a"),
    });
    expect(
        buildSourceContext(
            [file("a.ts", 4), file("b.ts", 4), file("c.ts", 0)],
            { maxFileBytes: 8, maxTotalBytes: 4 },
        ),
    ).toEqual([
        { path: "a.ts", content: "aaaa", truncated: false },
        { path: "b.ts", content: "", truncated: true },
        { path: "c.ts", content: "", truncated: false },
    ]);
});

test("complete context retains source beyond the default byte limits", () => {
    withTemporaryRepository((cwd) => {
        const largeSource = `export const value = "${"x".repeat(513 * 1024)}";\n`;
        writeFileSync(join(cwd, "tracked.ts"), largeSource);

        const limited = collectReviewInput(cwd, "diff");
        const complete = collectReviewInput(cwd, "diff", {
            completeContext: true,
        });

        expect(limited.sourceContext).toEqual([
            {
                path: "tracked.ts",
                content: "",
                truncated: true,
            },
        ]);
        expect(complete.sourceContext).toEqual([
            {
                path: "tracked.ts",
                content: largeSource,
                truncated: false,
            },
        ]);
    });
});

test("complete context rejects invalid UTF-8 source and default decoding is unchanged", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, "tracked.ts"),
            Buffer.from([0x65, 0x80, 0x78, 0x0a]),
        );

        expect(collectReviewInput(cwd, "project").sourceContext).toEqual([
            {
                path: "tracked.ts",
                content: "e\uFFFDx\n",
                truncated: false,
            },
        ]);
        expect(() =>
            collectReviewInput(cwd, "project", { completeContext: true }),
        ).toThrow(TypeError);
    });
});

test("complete context preserves a UTF-8 byte-order mark", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, "tracked.ts"),
            Buffer.concat([
                Buffer.from([0xef, 0xbb, 0xbf]),
                Buffer.from("export const value = true;\n"),
            ]),
        );

        expect(
            collectReviewInput(cwd, "project", { completeContext: true })
                .sourceContext,
        ).toEqual([
            {
                path: "tracked.ts",
                content: "\uFEFFexport const value = true;\n",
                truncated: false,
            },
        ]);
    });
});

test("complete context rejects invalid UTF-8 in Git diff output", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, "tracked.ts"),
            Buffer.from([0x65, 0x80, 0x78, 0x0a]),
        );

        expect(collectReviewInput(cwd, "diff").diff).toContain("\uFFFD");
        expect(() =>
            collectReviewInput(cwd, "diff", { completeContext: true }),
        ).toThrow(TypeError);
    });
});

test("complete context disables external Git diff while default mode honors it", () => {
    withTemporaryRepository((cwd) => {
        runGit(cwd, ["config", "diff.external", "true"]);
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");

        expect(collectReviewInput(cwd, "diff").diff).toBe("");
        const completeSnapshot = collectReviewInput(cwd, "diff", {
            completeContext: true,
            details: 1,
        });
        expect(completeSnapshot.unanchoredDiffPaths).toEqual([]);
        expect(completeSnapshot.diff).toContain(
            "diff --git a/tracked.ts b/tracked.ts",
        );
        expect(completeSnapshot.diff).toContain("@@ -1 +1 @@");
        expect(completeSnapshot.diff).toContain("+export const tracked = 2;");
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
        collectReviewInput(cwd, "staged", { details: "all" });
        collectReviewInput(cwd, "diff", { details: 1 });
        collectReviewInput(cwd, "project", { details: "all" });

        const after = {
            status: execFileSync("git", ["status", "--porcelain=v1", "-z"], {
                cwd,
            }),
            staged: execFileSync("git", ["show", ":tracked.ts"], { cwd }),
            index: readFileSync(indexPath),
            tracked: readFileSync(trackedPath),
            untracked: readFileSync(untrackedPath),
        };

        const keys = [
            "status",
            "staged",
            "index",
            "tracked",
            "untracked",
        ] as const;
        for (const key of keys) {
            expect(after[key].equals(before[key])).toBe(true);
        }
    });
});
