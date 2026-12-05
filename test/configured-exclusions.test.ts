import { expect, test } from "bun:test";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sourceReaderFor } from "@/scripts/certificate-verification/checkout.ts";
import { verifyCertificateBundle } from "@/scripts/certificate-verification/verify.ts";
import {
    checkDataset,
    nodeDatasetReader,
} from "@/scripts/prompt-quality/dataset.ts";
import { evaluateSample } from "@/scripts/prompt-quality/evaluate.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import {
    assertReviewSnapshotUnchanged,
    collectReviewInput,
} from "@/src/adapters/source.ts";
import { DEFAULT_AUDIT_RULE_IDS } from "@/src/audit/audit-rules.ts";
import { hasCompleteReviewSnapshot } from "@/src/audit/details/integrity.ts";
import { buildSourceManifest } from "@/src/audit/mece/source-manifest.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import { createReviewSourceSnapshot } from "@/src/audit/snapshot.ts";
import { runReview } from "@/src/index.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";
import { recordReport } from "@/test/review-test-helpers.ts";

const config = (exclude: readonly string[]) =>
    `exclude = [${exclude.map((path) => JSON.stringify(path)).join(", ")}]\n`;

const writeConfig = (cwd: string, exclude: readonly string[]) => {
    mkdirSync(join(cwd, ".noulint"), { recursive: true });
    writeFileSync(join(cwd, ".noulint", "config.toml"), config(exclude));
};

const withPrivateTemporaryDirectory = async <T>(
    run: (root: string) => T | Promise<T>,
) => {
    const root = mkdtempSync(join(tmpdir(), "noulint-configured-exclusion-"));
    try {
        return await run(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
};

const commitAll = (cwd: string) => {
    runGit(cwd, ["add", "--all"]);
    runGit(cwd, [
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--quiet",
        "-m",
        "fixture",
    ]);
};

const answeringFetch: Fetch = async (_url, init) => {
    const request: { questions: Record<string, NoulQuestion> } = JSON.parse(
        String(init?.body),
    );
    return Response.json({
        answers: Object.fromEntries(
            Object.keys(request.questions).map((id) => [
                id,
                { type: "noul", noul: 0.1 },
            ]),
        ),
        model: "jev-local-fixture",
        usage: { input_tokens: 1, output_tokens: 1 },
    });
};

const expectConfiguredCertificate = (path: string, cwd: string) => {
    const bundle: { certificates: MeceCertificate[] } = JSON.parse(
        readFileSync(path, "utf8"),
    );
    const certificate = bundle.certificates[0];
    if (certificate === undefined) throw new Error("Expected one certificate.");
    expect(certificate.snapshotManifest.exclusions).toContainEqual({
        path: "excluded.ts",
        reason: "configured",
    });
    expect(certificate.snapshotManifest.snapshot?.exclusions).toContainEqual(
        expect.objectContaining({
            path: "excluded.ts",
            reason: "configured",
            detail: ".noulint/config.toml#/exclude/0",
        }),
    );
    expect(
        certificate.snapshotManifest.snapshot?.exclusionConfig,
    ).toMatchObject({ path: ".noulint/config.toml", exclude: ["excluded.ts"] });
    expect(verifyCertificateBundle(bundle, sourceReaderFor(cwd))).toMatchObject(
        { status: "verified" },
    );
};

const createLiteralFixture = (cwd: string) => {
    mkdirSync(join(cwd, "folder", "nested"), { recursive: true });
    const files = [
        ["folder/nested/excluded.ts", "EXCLUDED_DIRECTORY_MARKER"],
        ["exact.ts", "EXCLUDED_EXACT_MARKER"],
        ["folderish.ts", "ALLOWED_PREFIX_MARKER"],
        ["literal[ab].ts", "EXCLUDED_LITERAL_MARKER"],
        ["literalX.ts", "ALLOWED_GLOBLIKE_MARKER"],
    ] as const;
    for (const [path, marker] of files)
        writeFileSync(join(cwd, path), `${marker}\n`);
    writeConfig(cwd, ["folder/", "exact.ts", "literal[ab].ts"]);
    commitAll(cwd);
    for (const [path, marker] of files)
        writeFileSync(join(cwd, path), `CHANGED_${marker}\n`);
};

const expectLiteralFixtureClassification = (
    input: ReturnType<typeof collectReviewInput>,
) => {
    const snapshot = input.snapshot;
    if (snapshot === undefined) throw new Error("Expected snapshot metadata.");
    expect(snapshot.expectedSources).toEqual(
        expect.arrayContaining([
            "folder/nested/excluded.ts",
            "exact.ts",
            "folderish.ts",
            "literal[ab].ts",
            "literalX.ts",
        ]),
    );
    expect(snapshot.exclusions).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                path: "folder/nested/excluded.ts",
                reason: "configured",
                detail: ".noulint/config.toml#/exclude/0",
            }),
            expect.objectContaining({
                path: "exact.ts",
                reason: "configured",
                detail: ".noulint/config.toml#/exclude/1",
            }),
            expect.objectContaining({
                path: "literal[ab].ts",
                reason: "configured",
                detail: ".noulint/config.toml#/exclude/2",
            }),
        ]),
    );
    expect(snapshot.exclusionConfig).toMatchObject({
        path: ".noulint/config.toml",
        exclude: ["folder/", "exact.ts", "literal[ab].ts"],
    });
    expect(input.reviewablePaths).toEqual(
        expect.arrayContaining(["folderish.ts", "literalX.ts"]),
    );
    for (const path of [
        "folder/nested/excluded.ts",
        "exact.ts",
        "literal[ab].ts",
    ])
        expect(input.reviewablePaths).not.toContain(path);
    expect(input.diff).toContain("CHANGED_ALLOWED_PREFIX_MARKER");
    expect(input.diff).toContain("CHANGED_ALLOWED_GLOBLIKE_MARKER");
    expect(input.diff).not.toContain("CHANGED_EXCLUDED_");
    expect(JSON.stringify(input.sourceContext)).not.toContain("EXCLUDED_");
};

test("configured paths are literal, classified once, and excluded before diff or context reads", () => {
    withTemporaryRepository((cwd) => {
        createLiteralFixture(cwd);
        const input = collectReviewInput(cwd, "diff", {
            completeContext: true,
        });
        expectLiteralFixtureClassification(input);
    });
});

test("all source modes apply worktree configuration and staged mode uses the index configuration", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "excluded.ts"), "EXCLUDED_INDEX_BYTES\n");
        writeFileSync(join(cwd, "allowed.ts"), "export const allowed = 1;\n");
        writeConfig(cwd, ["excluded.ts"]);
        commitAll(cwd);

        writeFileSync(join(cwd, "excluded.ts"), "EXCLUDED_WORKTREE_BYTES\n");
        writeFileSync(join(cwd, "allowed.ts"), "export const allowed = 2;\n");
        writeConfig(cwd, ["excluded.ts"]);
        runGit(cwd, [
            "add",
            "allowed.ts",
            "excluded.ts",
            ".noulint/config.toml",
        ]);
        writeFileSync(join(cwd, "excluded.ts"), "UNSTAGED_EXCLUDED_BYTES\n");
        writeConfig(cwd, ["allowed.ts"]);

        for (const source of ["diff", "project", "working-tree"] as const) {
            const input = collectReviewInput(cwd, source, {
                completeContext: true,
            });
            expect(input.reviewablePaths).toContain("excluded.ts");
            expect(input.reviewablePaths).not.toContain("allowed.ts");
            expect(input.snapshot?.exclusionConfig?.exclude).toEqual([
                "allowed.ts",
            ]);
        }

        writeFileSync(
            join(cwd, ".noulint", "config.toml"),
            "{ malformed worktree config",
        );
        const staged = collectReviewInput(cwd, "staged", {
            completeContext: true,
        });
        expect(staged.reviewablePaths).not.toContain("excluded.ts");
        expect(JSON.stringify(staged)).not.toContain("EXCLUDED_INDEX_BYTES");
        expect(JSON.stringify(staged)).not.toContain("EXCLUDED_WORKTREE_BYTES");
        expect(staged.snapshot?.exclusionConfig?.exclude).toEqual([
            "excluded.ts",
        ]);
    });
});

test("staged mode ignores a worktree-only configuration file", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, "excluded.ts"),
            "EXCLUDED_UNTRACKED_CONFIG_MARKER\n",
        );
        runGit(cwd, ["add", "excluded.ts"]);
        writeConfig(cwd, ["excluded.ts"]);

        const staged = collectReviewInput(cwd, "staged", {
            completeContext: true,
        });
        expect(staged.reviewablePaths).toContain("excluded.ts");
        expect(
            staged.sourceContext.map(({ content }) => content).join("\n"),
        ).toContain("EXCLUDED_UNTRACKED_CONFIG_MARKER");
        expect(staged.snapshot).not.toHaveProperty("exclusionConfig");
    });
});

test("staged file-to-directory replacement excludes only the exact old file path", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "EXCLUDED_OLD_FILE_MARKER\n");
        writeConfig(cwd, ["tracked.ts"]);
        commitAll(cwd);

        rmSync(join(cwd, "tracked.ts"));
        mkdirSync(join(cwd, "tracked.ts"));
        writeFileSync(
            join(cwd, "tracked.ts", "child.ts"),
            "export const child = 'ALLOWED_CHILD_MARKER';\n",
        );
        runGit(cwd, ["add", "--all"]);

        const input = collectReviewInput(cwd, "staged", {
            completeContext: true,
        });
        expect(input.diff).not.toContain("EXCLUDED_OLD_FILE_MARKER");
        expect(input.diff).toContain("ALLOWED_CHILD_MARKER");
        expect(
            input.sourceContext.map(({ content }) => content).join("\n"),
        ).toContain("ALLOWED_CHILD_MARKER");
    });
});

test("staged directory-to-file replacement excludes the old child but keeps the new file", () => {
    withTemporaryRepository((cwd) => {
        rmSync(join(cwd, "tracked.ts"));
        mkdirSync(join(cwd, "tracked.ts"));
        writeFileSync(
            join(cwd, "tracked.ts", "child.ts"),
            "EXCLUDED_OLD_CHILD_MARKER\n",
        );
        writeConfig(cwd, ["tracked.ts/"]);
        commitAll(cwd);

        rmSync(join(cwd, "tracked.ts"), { recursive: true });
        writeFileSync(join(cwd, "tracked.ts"), "ALLOWED_NEW_FILE_MARKER\n");
        runGit(cwd, ["add", "--all"]);

        const input = collectReviewInput(cwd, "staged", {
            completeContext: true,
        });
        expect(input.diff).not.toContain("EXCLUDED_OLD_CHILD_MARKER");
        expect(input.diff).toContain("ALLOWED_NEW_FILE_MARKER");
        expect(
            input.sourceContext.map(({ content }) => content).join("\n"),
        ).toContain("ALLOWED_NEW_FILE_MARKER");
    });
});

test("ignored configuration changes invalidate snapshots even when no path matches", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, ".gitignore"), ".noulint/config.toml\n");
        writeConfig(cwd, ["never-matches.ts"]);
        const before = collectReviewInput(cwd, "project", {
            completeContext: true,
        });
        writeConfig(cwd, ["also-never-matches.ts"]);
        const after = collectReviewInput(cwd, "project", {
            completeContext: true,
        });

        expect(() => assertReviewSnapshotUnchanged(before, after)).toThrow(
            "Review source snapshot changed or was altered.",
        );

        rmSync(join(cwd, ".noulint", "config.toml"));
        const deleted = collectReviewInput(cwd, "project", {
            completeContext: true,
        });
        expect(() => assertReviewSnapshotUnchanged(after, deleted)).toThrow(
            "Review source snapshot changed or was altered.",
        );
    });
});

test("diff snapshots bind an ignored config change without changing source membership", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, ".gitignore"), ".noulint/config.toml\n");
        writeConfig(cwd, ["never-matches.ts"]);
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        const before = collectReviewInput(cwd, "diff", {
            completeContext: true,
        });
        writeConfig(cwd, ["also-never-matches.ts"]);
        const after = collectReviewInput(cwd, "diff", {
            completeContext: true,
        });

        expect(before.snapshot?.expectedSources).not.toContain(
            ".noulint/config.toml",
        );
        expect(after.snapshot?.expectedSources).toEqual(
            before.snapshot?.expectedSources,
        );
        expect(after.diff).toBe(before.diff);
        expect(after.sourceContext).toEqual(before.sourceContext);
        expect(() => assertReviewSnapshotUnchanged(before, after)).toThrow(
            "Review source snapshot changed or was altered.",
        );
    });
});

test("configuration keeps Git ignore precedence and the first matching rule", () => {
    withTemporaryRepository((cwd) => {
        mkdirSync(join(cwd, "dir"));
        writeFileSync(join(cwd, "dir", "file.ts"), "EXCLUDED_OVERLAP_MARKER\n");
        writeFileSync(join(cwd, ".gitignore"), "tracked.ts\n");
        writeConfig(cwd, ["dir/", "dir/file.ts", "tracked.ts"]);

        const input = collectReviewInput(cwd, "project", {
            completeContext: true,
        });
        expect(input.snapshot?.exclusions).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    path: "dir/file.ts",
                    reason: "configured",
                    detail: ".noulint/config.toml#/exclude/0",
                }),
                expect.objectContaining({
                    path: "tracked.ts",
                    reason: "gitignore",
                }),
            ]),
        );
        expect(
            input.snapshot?.exclusions.filter(
                ({ path }) => path === "dir/file.ts",
            ),
        ).toHaveLength(1);
    });
});

test("rejects exclusions that cross a symlink ancestor when the child is missing", async () => {
    await withPrivateTemporaryDirectory(async (outsideRoot) => {
        await withTemporaryRepository((cwd) => {
            symlinkSync(outsideRoot, join(cwd, "outside"));
            writeConfig(cwd, ["outside/not-created.ts"]);

            expect(() => collectReviewInput(cwd, "project")).toThrow(
                "Invalid .noulint/config.toml: an exclusion cannot be inspected safely. No source was sent.",
            );
        });
    });
});

test("detail snapshot integrity accepts configured evidence and rejects a forged rule index", () => {
    withTemporaryRepository((cwd) => {
        writeConfig(cwd, ["tracked.ts"]);
        const input = collectReviewInput(cwd, "project", {
            completeContext: true,
        });
        if (input.snapshot === undefined)
            throw new Error("Expected complete snapshot metadata.");
        expect(hasCompleteReviewSnapshot(input)).toBe(true);

        const forged = {
            ...input,
            snapshot: createReviewSourceSnapshot(input, {
                expectedSources: input.snapshot.expectedSources,
                files: input.snapshot.files,
                exclusions: input.snapshot.exclusions.map((exclusion) =>
                    exclusion.reason === "configured"
                        ? {
                              ...exclusion,
                              detail: ".noulint/config.toml#/exclude/99",
                          }
                        : exclusion,
                ),
                directories: input.snapshot.directories,
                exclusionConfig: input.snapshot.exclusionConfig,
            }),
        };
        expect(hasCompleteReviewSnapshot(forged)).toBe(false);
    });
});

test("unsnapshotted manifests retain configured path classifications", () => {
    withTemporaryRepository((cwd) => {
        writeConfig(cwd, ["tracked.ts"]);
        const input = collectReviewInput(cwd, "project");
        const manifest = buildSourceManifest(input);

        expect(manifest.exclusions).toContainEqual({
            path: "tracked.ts",
            reason: "configured",
        });
    });
});

test.each([
    'exclude = ["secret.ts"]\nexclude = ["other.ts"]',
    "unknown = true\n",
    'exclude = "secret.ts"',
    'exclude = [""]',
    'exclude = ["/secret.ts"]',
    'exclude = ["../secret.ts"]',
    'exclude = ["dir\\\\secret.ts"]',
    'exclude = ["*.ts"]',
    'exclude = ["!secret.ts"]',
    "[invalid",
])(
    "rejects invalid exclusion configuration before provider requests",
    async (contents) => {
        let requests = 0;
        const outcome = await withTemporaryRepository((cwd) => {
            mkdirSync(join(cwd, ".noulint"), { recursive: true });
            writeFileSync(join(cwd, ".noulint", "config.toml"), contents);
            writeFileSync(
                join(cwd, "secret.ts"),
                "DO_NOT_LEAK_CONFIG_OR_SOURCE_CONTENT\n",
            );
            return runReview({
                cwd,
                source: "project",
                apiKey: "configured-exclusion-test-key",
                fetch: async () => {
                    requests += 1;
                    return Response.json({});
                },
            });
        });

        expect(outcome).toMatchObject({ status: "ERROR", exitCode: 2 });
        if (outcome.status !== "ERROR")
            throw new Error("Expected config failure.");
        expect(outcome.message).not.toContain(contents);
        expect(outcome.message).not.toContain(
            "DO_NOT_LEAK_CONFIG_OR_SOURCE_CONTENT",
        );
        expect(requests).toBe(0);
    },
);

test("rejects a symlinked configuration before provider requests", async () => {
    let requests = 0;
    const outcome = await withPrivateTemporaryDirectory((outsideRoot) =>
        withTemporaryRepository((cwd) => {
            const outside = join(outsideRoot, "outside-config.toml");
            writeFileSync(outside, config(["tracked.ts"]));
            mkdirSync(join(cwd, ".noulint"), { recursive: true });
            symlinkSync(outside, join(cwd, ".noulint", "config.toml"));
            return runReview({
                cwd,
                source: "project",
                apiKey: "configured-exclusion-test-key",
                fetch: async () => {
                    requests += 1;
                    return Response.json({});
                },
            });
        }),
    );

    expect(outcome).toMatchObject({ status: "ERROR", exitCode: 2 });
    expect(requests).toBe(0);
});

test("rejects a symlinked .noulint configuration directory", async () => {
    let requests = 0;
    const outcome = await withPrivateTemporaryDirectory((outsideRoot) =>
        withTemporaryRepository((cwd) => {
            symlinkSync(outsideRoot, join(cwd, ".noulint"));
            return runReview({
                cwd,
                source: "project",
                apiKey: "configured-exclusion-test-key",
                fetch: async () => {
                    requests += 1;
                    return Response.json({});
                },
            });
        }),
    );

    expect(outcome).toMatchObject({ status: "ERROR", exitCode: 2 });
    expect(requests).toBe(0);
});

test.each(["diff", "project", "staged", "working-tree"] as const)(
    "%s explicit exclusions override the repository config, including an empty list",
    (source) => {
        withTemporaryRepository((cwd) => {
            writeFileSync(join(cwd, "excluded.ts"), "EXCLUDED_MARKER\n");
            writeConfig(cwd, ["excluded.ts"]);
            commitAll(cwd);
            writeFileSync(
                join(cwd, "excluded.ts"),
                "CHANGED_EXCLUDED_MARKER\n",
            );
            if (source === "staged") runGit(cwd, ["add", "excluded.ts"]);

            const overridden = collectReviewInput(cwd, source, {
                completeContext: true,
                exclusionOverride: ["allowed.ts"],
            });
            expect(overridden.reviewablePaths).toContain("excluded.ts");
            expect(overridden.snapshot?.exclusionConfig?.exclude).toEqual([
                "allowed.ts",
            ]);

            const cleared = collectReviewInput(cwd, source, {
                completeContext: true,
                exclusionOverride: [],
            });
            expect(cleared.reviewablePaths).toContain("excluded.ts");
            expect(cleared.snapshot?.exclusionConfig?.exclude).toEqual([]);
        });
    },
);

test.each(["diff", "project", "staged", "working-tree"] as const)(
    "%s requires migration from legacy exclusions before provider requests",
    async (source) => {
        await withTemporaryRepository(async (cwd) => {
            writeFileSync(join(cwd, "excluded.ts"), "export const old = 1;\n");
            writeFileSync(
                join(cwd, ".noulint.json"),
                '{"exclude":["excluded.ts"]}\n',
            );
            commitAll(cwd);
            writeFileSync(join(cwd, "excluded.ts"), "LEGACY_CONFIG_MARKER\n");
            writeFileSync(
                join(cwd, "tracked.ts"),
                "ALLOWED_MIGRATION_MARKER\n",
            );
            if (source === "staged")
                runGit(cwd, ["add", "excluded.ts", "tracked.ts"]);

            const bodies: string[] = [];
            const review = () =>
                runReview({
                    cwd,
                    source,
                    apiKey: "configured-exclusion-test-key",
                    fetch: async (url, init) => {
                        bodies.push(String(init?.body));
                        return answeringFetch(url, init);
                    },
                });

            const rejected = await review();
            expect(rejected).toMatchObject({ status: "ERROR", exitCode: 2 });
            if (rejected.status !== "ERROR")
                throw new Error("Expected legacy migration failure.");
            expect(rejected.message).toContain("Legacy .noulint.json");
            expect(rejected.message).toContain(".noulint/config.toml");
            expect(rejected.message).not.toContain("excluded.ts");
            expect(bodies).toEqual([]);

            writeConfig(cwd, ["excluded.ts"]);
            if (source === "staged") {
                expect(await review()).toMatchObject({
                    status: "ERROR",
                    exitCode: 2,
                });
                expect(bodies).toEqual([]);
                runGit(cwd, ["add", ".noulint/config.toml"]);
            }

            expect(await review()).toEqual({ status: "PASS", exitCode: 0 });
            expect(bodies.length).toBeGreaterThan(0);
            expect(bodies.join("\n")).toContain("ALLOWED_MIGRATION_MARKER");
            expect(bodies.join("\n")).not.toContain("LEGACY_CONFIG_MARKER");
        });
    },
);

test("staged review does not use a worktree-only legacy marker", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, ".noulint.json"), '{"exclude":[]}\n');
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        runGit(cwd, ["add", "tracked.ts"]);

        const input = collectReviewInput(cwd, "staged", {
            completeContext: true,
        });
        expect(input.reviewablePaths).toContain("tracked.ts");
        expect(input.snapshot).not.toHaveProperty("exclusionConfig");
    });
});

test("an explicit empty user exclusion policy takes precedence over the legacy marker", () => {
    withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, ".noulint.json"),
            '{"exclude":["tracked.ts"]}\n',
        );

        const input = collectReviewInput(cwd, "project", {
            completeContext: true,
            exclusionOverride: [],
            exclusionOrigin: "user",
        });
        expect(input.reviewablePaths).toContain("tracked.ts");
        expect(input.snapshot?.exclusionConfig).toMatchObject({
            source: "user",
            exclude: [],
        });
    });
});

test("losing TOML after source collection stops before the first provider request", async () => {
    await withTemporaryRepository(async (cwd) => {
        writeFileSync(join(cwd, "excluded.ts"), "SNAPSHOT_EXCLUSION_MARKER\n");
        writeFileSync(
            join(cwd, ".noulint.json"),
            '{"exclude":["excluded.ts"]}\n',
        );
        writeConfig(cwd, ["excluded.ts"]);
        commitAll(cwd);
        let removed = false;
        let calls = 0;

        const outcome = await runReview({
            cwd,
            source: "project",
            apiKey: "configured-exclusion-test-key",
            output: ({ message }) => {
                if (!removed && message.startsWith("SKIP configured source:")) {
                    rmSync(join(cwd, ".noulint", "config.toml"));
                    removed = true;
                }
            },
            fetch: async (url, init) => {
                calls += 1;
                return answeringFetch(url, init);
            },
        });

        expect(removed).toBe(true);
        expect(outcome).toMatchObject({
            status: "ERROR",
            exitCode: 2,
            message: expect.stringContaining("Legacy .noulint.json"),
        });
        expect(calls).toBe(0);
    });
});

test("rejects unsafe paths in an explicit exclusion override", () => {
    withTemporaryRepository((cwd) => {
        expect(() =>
            collectReviewInput(cwd, "project", {
                exclusionOverride: ["../outside.ts"],
            }),
        ).toThrow("is not a literal root-relative path");
    });
});

test.each(["diff", "project", "staged", "working-tree"] as const)(
    "%s public review never sends configured source bytes",
    async (source) => {
        const bodies: string[] = [];
        const outcome = await withTemporaryRepository(async (cwd) => {
            writeFileSync(
                join(cwd, "excluded.ts"),
                "BASE_EXCLUDED_MODE_MARKER\n",
            );
            writeFileSync(
                join(cwd, "allowed.ts"),
                "export const allowed = 1;\n",
            );
            writeConfig(cwd, ["excluded.ts"]);
            commitAll(cwd);
            writeFileSync(
                join(cwd, "excluded.ts"),
                "EXCLUDED_REQUEST_MODE_MARKER\n",
            );
            writeFileSync(
                join(cwd, "allowed.ts"),
                "ALLOWED_REQUEST_MODE_MARKER\n",
            );
            if (source === "staged")
                runGit(cwd, ["add", "allowed.ts", "excluded.ts"]);

            return runReview({
                cwd,
                source,
                apiKey: "configured-exclusion-test-key",
                fetch: async (_url, init) => {
                    bodies.push(String(init?.body));
                    return answeringFetch(_url, init);
                },
            });
        });

        expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
        expect(bodies.length).toBeGreaterThan(0);
        expect(bodies.join("\n")).toContain("ALLOWED_REQUEST_MODE_MARKER");
        expect(bodies.join("\n")).not.toContain("EXCLUDED_REQUEST_MODE_MARKER");
    },
);

test("public review excludes configured bytes from requests and certifies their provenance", async () => {
    const { report, output } = recordReport();
    const requests: string[] = [];
    await withPrivateTemporaryDirectory((outputRoot) =>
        withTemporaryRepository(async (cwd) => {
            writeFileSync(
                join(cwd, "excluded.ts"),
                "EXCLUDED_PROVIDER_MARKER\n",
            );
            writeFileSync(join(cwd, "allowed.ts"), "ALLOWED_PROVIDER_MARKER\n");
            writeConfig(cwd, ["excluded.ts"]);
            commitAll(cwd);
            const certificatePath = join(outputRoot, "certificate.json");
            const outcome = await runReview({
                cwd,
                source: "project",
                apiKey: "configured-exclusion-test-key",
                fetch: async (_url, init) => {
                    const body = String(init?.body);
                    requests.push(body);
                    return await answeringFetch(_url, init);
                },
                output,
                certificatePath,
            });

            expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
            expect(requests).toHaveLength(1);
            expect(requests.join("\n")).toContain("ALLOWED_PROVIDER_MARKER");
            expect(requests.join("\n")).not.toContain(
                "EXCLUDED_PROVIDER_MARKER",
            );
            expect(report.all.join("\n")).toContain("excluded.ts");
            expect(report.all.join("\n")).toContain("configured");

            expectConfiguredCertificate(certificatePath, cwd);
        }),
    );
});

test("all project paths excluded keeps the existing empty-target result and reports exclusions", async () => {
    let requests = 0;
    const { report, output } = recordReport();
    const outcome = await withTemporaryRepository((cwd) => {
        writeConfig(cwd, ["tracked.ts", ".noulint/config.toml"]);
        return runReview({
            cwd,
            source: "project",
            apiKey: "configured-exclusion-test-key",
            fetch: async () => {
                requests += 1;
                return Response.json({});
            },
            output,
        });
    });

    expect(outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toBe(0);
    expect(report.all.join("\n")).toContain("tracked.ts");
    expect(report.all.join("\n")).toContain("configured");
});

test("configuration-free inputs keep the legacy shape", () => {
    withTemporaryRepository((cwd) => {
        const plain = collectReviewInput(cwd, "project", {
            completeContext: true,
        });
        expect(plain).not.toHaveProperty("configuredExclusions");
        expect(plain.snapshot).not.toHaveProperty("exclusionConfig");
        expect(plain.snapshot?.exclusions).toEqual([]);
    });
});

test("prompt-quality evaluation does not inherit the repository exclusion config", async () => {
    const dataset = checkDataset(
        nodeDatasetReader(
            join(import.meta.dir, "..", "eval", "prompt-quality"),
        ),
        DEFAULT_AUDIT_RULE_IDS,
    );
    if (!dataset.ok) throw new Error(dataset.issues.join("\n"));
    const sample = dataset.dataset.samples.find(
        ({ id }) => id === "ts-dev-f01-violation",
    );
    if (sample === undefined)
        throw new Error("Prompt-quality fixture is missing.");

    const evaluation = await evaluateSample(sample, {
        connection: { apiKey: "configured-exclusion-test-key" },
        transport: async (_url, init) => {
            const request: { questions: Record<string, NoulQuestion> } =
                JSON.parse(String(init?.body));
            return Response.json({
                answers: Object.fromEntries(
                    Object.keys(request.questions).map((id) => [
                        id,
                        {
                            type: "noul",
                            noul: id === sample.rule ? 0.8 : 0.1,
                        },
                    ]),
                ),
                model: "jev-local-fixture",
                usage: { input_tokens: 1, output_tokens: 1 },
            });
        },
        experimentalOptIn: false,
        ruleIds: DEFAULT_AUDIT_RULE_IDS,
    });

    expect(evaluation.status).toBe("answered");
    if (evaluation.status !== "answered") throw new Error(evaluation.message);
    expect(evaluation.probability).toBe(0.8);
});
