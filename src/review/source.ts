import { isAbsolute, resolve } from "node:path";

import {
    collectDiffPaths,
    collectIgnoredPathPolicies,
    collectIgnoredPaths,
    collectProjectPaths,
    resolveGitRoot,
    runGit,
} from "@/src/git/repository.ts";
import {
    buildSourceContext,
    collectReviewableFiles,
    readWorkingTreeFile,
} from "@/src/review/files.ts";
import { isGeneratedPath, isSensitivePath } from "@/src/review/path-policy.ts";
import {
    captureAbsoluteFileVersion,
    capturePathIdentity,
    captureRootDirectoryIdentity,
    createReviewSourceSnapshot,
    freezeReviewInput,
    hashSnapshotValue,
} from "@/src/review/snapshot.ts";
import type { SourcePaths } from "@/src/type/git.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    ReviewFileReader,
    ReviewFileVersionIdentity,
    SourceContextLimits,
} from "@/src/type/review/files.ts";
import type {
    ReviewInput,
    ReviewInputCollectionOptions,
    ReviewLabels,
    ReviewSnapshotExclusion,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

export { resolveGitRoot } from "@/src/git/repository.ts";
export { assertReviewSnapshotUnchanged } from "@/src/review/snapshot.ts";
export type {
    ReviewFileContext,
    ReviewInput,
    ReviewLabels,
    ReviewSnapshotExclusion,
    ReviewSourceName,
    ReviewSourceSnapshot,
    SkippedReviewFile,
} from "@/src/type/review/source.ts";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_SOURCE_CONTEXT_BYTES = 512 * 1024;

const DIFF_SOURCE_CONTEXT_LIMITS: SourceContextLimits = {
    maxFileBytes: MAX_FILE_BYTES,
    maxTotalBytes: MAX_TOTAL_SOURCE_CONTEXT_BYTES,
};

type ReadDiffOptions = {
    cached?: boolean;
    strictUtf8?: boolean;
};

type ReviewSourceStrategy = {
    labels: ReviewLabels;
    collectPaths: (cwd: string, includeIgnored: boolean) => SourcePaths;
    readDiff: (
        cwd: string,
        paths: readonly string[],
        ignoredPaths: readonly string[],
        options: ReadDiffOptions,
    ) => string;
    sourceContextLimits: SourceContextLimits | null;
};

type GitIndexEntry = {
    mode: string;
    objectId: string;
    stage: number;
    path: string;
};

type GitIndexSnapshot = {
    entriesByPath: Map<string, GitIndexEntry[]>;
    treeHash: string;
    fileIdentity: ReviewFileVersionIdentity;
};

type PathState = {
    path: string;
    identity?: ReviewFileIdentity;
    problem?: "missing" | "unsafe" | "unavailable";
};

type SourceInventory = {
    paths: SourcePaths;
    expectedSources: string[];
    ignorePolicies: ReturnType<typeof collectIgnoredPathPolicies>;
};

const parseGitIndexEntries = (output: Buffer) => {
    const records = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(output)
        .split("\0");
    if (records.at(-1) === "") {
        records.pop();
    }

    const entries: GitIndexEntry[] = [];
    for (const record of records) {
        const separator = record.indexOf("\t");
        const fields = record.slice(0, separator).split(" ");
        const path = record.slice(separator + 1);
        const mode = fields[0];
        const objectId = fields[1];
        const stage = Number(fields[2]);
        if (
            separator < 0 ||
            mode === undefined ||
            objectId === undefined ||
            !/^[0-9a-f]+$/.test(objectId) ||
            !Number.isSafeInteger(stage) ||
            stage < 0 ||
            stage > 3 ||
            path.length === 0
        ) {
            throw new Error("Git returned malformed index entries.");
        }
        entries.push({ mode, objectId, stage, path });
    }
    return entries;
};

const captureGitIndex = (cwd: string) => {
    const output = runGit(["ls-files", "--stage", "-z"], cwd);
    const indexPath = runGit(["rev-parse", "--git-path", "index"], cwd)
        .toString("utf8")
        .trim();
    const absoluteIndexPath = isAbsolute(indexPath)
        ? indexPath
        : resolve(cwd, indexPath);
    const entriesByPath = new Map<string, GitIndexEntry[]>();
    for (const entry of parseGitIndexEntries(output)) {
        const entries = entriesByPath.get(entry.path) ?? [];
        entries.push(entry);
        entriesByPath.set(entry.path, entries);
    }
    return {
        entriesByPath,
        treeHash: hashSnapshotValue(output),
        fileIdentity: captureAbsoluteFileVersion(absoluteIndexPath),
    };
};

const gitIdentityForPath = (index: GitIndexSnapshot, path: string) => {
    const entries = index.entriesByPath.get(path);
    const entry = entries?.find(({ stage }) => stage === 0) ?? entries?.[0];
    if (entry === undefined) return undefined;
    return {
        kind: "git",
        mode: entry.mode,
        objectId: entry.objectId,
        stage: entries?.length === 1 ? entry.stage : 1,
    } satisfies ReviewFileIdentity;
};

const readIndexFile = (
    path: string,
    cwd: string,
    index: GitIndexSnapshot,
    expectedIdentity?: ReviewFileIdentity,
) => {
    const entries = index.entriesByPath.get(path) ?? [];
    const entry =
        entries.length === 1 && entries[0]?.stage === 0
            ? entries[0]
            : undefined;
    if (entry === undefined) {
        return {
            kind: "read-error",
            message: "Staged source entry is unavailable.",
        } as const;
    }
    const identity: ReviewFileIdentity = {
        kind: "git",
        mode: entry.mode,
        objectId: entry.objectId,
        stage: entry.stage,
    };
    if (
        expectedIdentity !== undefined &&
        JSON.stringify(expectedIdentity) !== JSON.stringify(identity)
    ) {
        return {
            kind: "read-error",
            message: "Staged source changed while being collected.",
        } as const;
    }
    if (entry.mode === "120000") {
        return { kind: "unsupported", reason: "symbolic-link" } as const;
    }
    if (entry.mode !== "100644" && entry.mode !== "100755") {
        return { kind: "unsupported", reason: "not-regular-file" } as const;
    }
    try {
        return {
            kind: "content",
            content: runGit(["cat-file", "blob", entry.objectId], cwd),
            identity,
        } as const;
    } catch (error) {
        return {
            kind: "read-error",
            message: error instanceof Error ? error.message : String(error),
        } as const;
    }
};

const indexFileReader = (
    index: GitIndexSnapshot | undefined,
): ReviewFileReader =>
    index === undefined
        ? () => ({
              kind: "read-error",
              message: "Staged source index is unavailable.",
          })
        : (path, cwd, expectedIdentity) =>
              readIndexFile(path, cwd, index, expectedIdentity);

const readDiff = (
    cwd: string,
    paths: readonly string[],
    ignoredPaths: readonly string[],
    options: ReadDiffOptions = {},
) => {
    if (paths.length === 0) return "";

    const output = runGit(
        [
            // Gitが無関係なファイルの内容を読んでインデックスを更新するのを防ぎます。
            "-c",
            "diff.autoRefreshIndex=false",
            "diff",
            ...(options.strictUtf8 ? ["--no-ext-diff", "--no-textconv"] : []),
            ...(options.cached ? ["--cached"] : []),
            // 名前変更やコピーの類似度を判定する際も、除外したファイルは読みません。
            ...(ignoredPaths.length > 0 ? ["--no-renames"] : []),
            "--",
            ...ignoredPaths.map((path) => `:(top,exclude,literal)${path}`),
        ],
        cwd,
    );

    return options.strictUtf8
        ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
              output,
          )
        : output.toString("utf8");
};

const gitDiffStrategy: ReviewSourceStrategy = {
    labels: {
        change: "git diff",
        noChanges: "No git diff changes.",
        noReviewableChanges: "No reviewable git diff source changes.",
        noDiff: "Git diff produced no output.",
    },
    collectPaths: (cwd) => collectDiffPaths(cwd),
    readDiff,
    sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
};

const sourceStrategies: Record<ReviewSourceName, ReviewSourceStrategy> = {
    diff: gitDiffStrategy,
    project: {
        labels: {
            change: "project",
            noChanges: "No project files.",
            noReviewableChanges: "No reviewable project source files.",
            noDiff: "Project review does not use a diff.",
        },
        collectPaths: (cwd, includeIgnored) =>
            collectProjectPaths(cwd, includeIgnored),
        readDiff: () => "",
        sourceContextLimits: null,
    },
    staged: {
        labels: {
            change: "staged",
            noChanges: "No staged changes.",
            noReviewableChanges: "No reviewable staged source changes.",
            noDiff: "Git diff --cached produced no output.",
        },
        collectPaths: (cwd) => collectDiffPaths(cwd, true),
        readDiff: (cwd, paths, ignoredPaths, options) =>
            readDiff(cwd, paths, ignoredPaths, { ...options, cached: true }),
        sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
    },
    "working-tree": gitDiffStrategy,
};

const inventoryFor = (
    cwd: string,
    strategy: ReviewSourceStrategy,
    completeContext: boolean,
) => {
    const collectedPaths = strategy.collectPaths(cwd, completeContext);
    const additionalIgnored = collectIgnoredPaths(
        [
            ...new Set([
                ...collectedPaths.changedPaths,
                ...collectedPaths.contextPaths,
            ]),
        ],
        cwd,
    );
    const ignoredPaths = [
        ...new Set([...collectedPaths.ignoredPaths, ...additionalIgnored]),
    ];
    const ignored = new Set(ignoredPaths);
    const paths: SourcePaths = {
        ...collectedPaths,
        changedPaths: collectedPaths.changedPaths.filter(
            (path) => !ignored.has(path),
        ),
        contextPaths: collectedPaths.contextPaths.filter(
            (path) => !ignored.has(path),
        ),
        ignoredPaths,
    };
    const expectedSources = [
        ...new Set([
            ...(collectedPaths.expectedPaths ?? [
                ...collectedPaths.changedPaths,
                ...collectedPaths.ignoredPaths,
            ]),
            ...additionalIgnored,
        ]),
    ];
    paths.expectedPaths = expectedSources;
    const ignorePolicies = completeContext
        ? collectIgnoredPathPolicies(paths.ignoredPaths, cwd).toSorted(
              (left, right) =>
                  left.path.localeCompare(right.path) ||
                  left.source.localeCompare(right.source) ||
                  left.line - right.line,
          )
        : [];
    return { paths, expectedSources, ignorePolicies };
};

const pathStateFor = (
    root: string,
    path: string,
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
) => {
    if (source === "staged") {
        const identity =
            index === undefined ? undefined : gitIdentityForPath(index, path);
        return identity === undefined
            ? ({ path, problem: "missing" } satisfies PathState)
            : ({ path, identity } satisfies PathState);
    }
    try {
        return { path, identity: capturePathIdentity(root, path) };
    } catch (error) {
        const code =
            error instanceof Error && "code" in error ? error.code : undefined;
        const message = error instanceof Error ? error.message : "";
        const problem: "missing" | "unsafe" | "unavailable" =
            code === "ENOENT" || code === "ENOTDIR"
                ? "missing"
                : message.includes("unsupported ancestor")
                  ? "unsafe"
                  : "unavailable";
        return { path, problem } satisfies PathState;
    }
};

const pathStatesFor = (
    root: string,
    paths: readonly string[],
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
) => paths.toSorted().map((path) => pathStateFor(root, path, source, index));

const stateIdentity = (states: readonly PathState[], path: string) =>
    states.find((state) => state.path === path)?.identity;

const identityCaptureFor =
    (
        source: ReviewSourceName,
        index: GitIndexSnapshot | undefined,
        states: readonly PathState[],
    ) =>
    (path: string) => {
        if (source === "staged") {
            return index === undefined
                ? undefined
                : gitIdentityForPath(index, path);
        }
        const state = states.find((item) => item.path === path);
        if (state?.problem === "unsafe" || state?.problem === "unavailable") {
            throw new Error("Source path identity could not be captured.");
        }
        return stateIdentity(states, path);
    };

const collectionState = (
    inventory: SourceInventory,
    states: readonly PathState[],
    index: GitIndexSnapshot | undefined,
    rootIdentity: ReviewDirectoryIdentity | undefined,
) => ({
    paths: inventory.paths,
    expectedSources: inventory.expectedSources,
    ignorePolicies: inventory.ignorePolicies,
    pathStates: states,
    ...(index === undefined
        ? {}
        : {
              indexTreeHash: index.treeHash,
              indexFileIdentity: index.fileIdentity,
          }),
    ...(rootIdentity === undefined ? {} : { rootIdentity }),
});

const assertCollectionStable = (before: unknown, after: unknown) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) {
        throw new Error(
            "Source changed while the review snapshot was being collected.",
        );
    }
};

const parseIgnorePolicies = (inventory: SourceInventory) =>
    new Map(inventory.ignorePolicies.map((policy) => [policy.path, policy]));

const snapshotExclusions = (
    source: ReviewSourceName,
    inventory: SourceInventory,
    reviewable: ReturnType<typeof collectReviewableFiles>,
    states: readonly PathState[],
) => {
    const ignoredPaths = new Set(inventory.paths.ignoredPaths);
    const policies = parseIgnorePolicies(inventory);
    const exclusions: ReviewSnapshotExclusion[] = [...reviewable.exclusions];
    for (const path of ignoredPaths) {
        const policy = policies.get(path);
        if (policy === undefined) {
            throw new Error(
                "Git ignore policy changed while collecting the snapshot.",
            );
        }
        const identity = stateIdentity(states, path);
        exclusions.push({
            path,
            reason: "gitignore",
            policy: {
                source: policy.source,
                line: policy.line,
                pattern: policy.pattern,
            },
            ...(identity === undefined ? {} : { identity }),
        });
    }

    const classified = new Set([
        ...reviewable.files.map(({ path }) => path),
        ...exclusions.map(({ path }) => path),
    ]);
    for (const path of inventory.expectedSources) {
        if (classified.has(path)) continue;
        if (
            source !== "project" &&
            !inventory.paths.contextPaths.includes(path)
        ) {
            const identity = stateIdentity(states, path);
            exclusions.push({
                path,
                reason: "diff-only",
                ...(identity === undefined ? {} : { identity }),
            });
            classified.add(path);
            continue;
        }
        throw new Error("A source path was not classified during collection.");
    }
    return exclusions;
};

const directoriesFor = (
    source: ReviewSourceName,
    states: readonly PathState[],
    rootIdentity: ReviewDirectoryIdentity | undefined,
): ReviewDirectoryIdentity[] => {
    if (source === "staged" || rootIdentity === undefined) return [];
    const directories = new Map<string, ReviewDirectoryIdentity>();
    directories.set(rootIdentity.path, rootIdentity);
    for (const state of states) {
        if (state.identity?.kind !== "filesystem") continue;
        for (const directory of state.identity.ancestors) {
            directories.set(directory.path, directory);
        }
    }
    return [...directories.values()];
};

const collectUnanchoredDiffPaths = (cwd: string, paths: readonly string[]) => {
    if (paths.length === 0) return [];

    if (process.env["GIT_EXTERNAL_DIFF"] !== undefined) return [...paths];
    try {
        if (runGit(["config", "--get", "diff.external"], cwd).length > 0) {
            return [...paths];
        }
    } catch (error) {
        if (
            !(error instanceof Error && "status" in error && error.status === 1)
        ) {
            throw error;
        }
    }

    const attributes = runGit(
        ["check-attr", "-z", "--stdin", "diff"],
        cwd,
        Buffer.from(`${paths.join("\0")}\0`),
    )
        .toString("utf8")
        .split("\0");
    const unanchored: string[] = [];
    for (let index = 0; index + 2 < attributes.length; index += 3) {
        const path = attributes[index];
        const driver = attributes[index + 2];
        // A named driver may transform lines or replace the diff entirely. Its
        // unified-diff syntax alone cannot prove a mapping back to source lines.
        const namedDriver =
            driver !== "unspecified" && driver !== "set" && driver !== "unset";
        if (path !== undefined && namedDriver) {
            unanchored.push(path);
        }
    }
    return unanchored;
};

/** Collects one input snapshot; complete context also records immutable source metadata. */
export const collectReviewInput = (
    cwd: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions = {},
) => {
    const root = resolveGitRoot(cwd);
    const strategy = sourceStrategies[source];
    const completeContext = options.completeContext === true;
    const rootIdentityBefore =
        completeContext && source !== "staged"
            ? captureRootDirectoryIdentity(root)
            : undefined;
    const indexBefore =
        source === "project" ? undefined : captureGitIndex(root);
    const inventoryBefore = inventoryFor(root, strategy, completeContext);
    const expectedSources = inventoryBefore.expectedSources;
    const pathStatesBefore = pathStatesFor(
        root,
        expectedSources,
        source,
        indexBefore,
    );
    const paths = inventoryBefore.paths;
    const ignoredPaths = new Set(paths.ignoredPaths);
    const changedPaths = paths.changedPaths.filter(
        (path) => !ignoredPaths.has(path),
    );
    if (source !== "project" && changedPaths.some(isSensitivePath)) {
        throw new Error(
            "Sensitive paths are present in the review diff; no source was sent. Remove them from the diff or explicitly exclude them with Git ignore rules.",
        );
    }
    const contextPaths = paths.contextPaths.filter(
        (path) => !ignoredPaths.has(path),
    );
    const readFile =
        source === "staged"
            ? indexFileReader(indexBefore)
            : readWorkingTreeFile;
    const captureIdentity =
        completeContext || source === "staged"
            ? identityCaptureFor(source, indexBefore, pathStatesBefore)
            : undefined;
    const reviewable = collectReviewableFiles(contextPaths, root, {
        readFile,
        isGeneratedPath,
        isSensitivePath,
        ...(captureIdentity === undefined ? {} : { captureIdentity }),
    });

    const strictUtf8 = completeContext;
    const captureDiffLocations =
        source !== "project" &&
        options.details !== undefined &&
        options.details !== 0;
    const locationMetadata = captureDiffLocations
        ? {
              unanchoredDiffPaths: strictUtf8
                  ? []
                  : collectUnanchoredDiffPaths(root, changedPaths),
          }
        : {};

    const input: ReviewInput = {
        source,
        labels: strategy.labels,
        changedPaths,
        reviewablePaths: reviewable.files.map((file) => file.path),
        diff: strategy.readDiff(root, changedPaths, paths.ignoredPaths, {
            strictUtf8,
        }),
        ...locationMetadata,
        sourceContext: buildSourceContext(
            reviewable.files,
            completeContext ? null : strategy.sourceContextLimits,
            { strictUtf8 },
        ),
        skippedSensitive: reviewable.skippedSensitive,
        skippedGenerated: reviewable.skippedGenerated,
        skippedUnsupported: reviewable.skippedUnsupported,
    };

    if (!completeContext) {
        if (indexBefore !== undefined) {
            const indexAfter = captureGitIndex(root);
            assertCollectionStable(
                {
                    treeHash: indexBefore.treeHash,
                    fileIdentity: indexBefore.fileIdentity,
                },
                {
                    treeHash: indexAfter.treeHash,
                    fileIdentity: indexAfter.fileIdentity,
                },
            );
        }
        return input;
    }

    const inventoryAfter = inventoryFor(root, strategy, true);
    const indexAfter = source === "project" ? undefined : captureGitIndex(root);
    const pathStatesAfter = pathStatesFor(
        root,
        inventoryAfter.expectedSources,
        source,
        indexAfter,
    );
    const rootIdentityAfter =
        source === "staged" ? undefined : captureRootDirectoryIdentity(root);
    const ignoredAfter = new Set(inventoryAfter.paths.ignoredPaths);
    const changedPathsAfter = inventoryAfter.paths.changedPaths.filter(
        (path) => !ignoredAfter.has(path),
    );
    const diffAfter = strategy.readDiff(
        root,
        changedPathsAfter,
        inventoryAfter.paths.ignoredPaths,
        { strictUtf8: true },
    );
    assertCollectionStable(
        collectionState(
            inventoryBefore,
            pathStatesBefore,
            indexBefore,
            rootIdentityBefore,
        ),
        collectionState(
            inventoryAfter,
            pathStatesAfter,
            indexAfter,
            rootIdentityAfter,
        ),
    );
    if (input.diff !== diffAfter) {
        throw new Error(
            "Source diff changed while the review snapshot was being collected.",
        );
    }

    const exclusions = snapshotExclusions(
        source,
        inventoryBefore,
        reviewable,
        pathStatesBefore,
    );
    const files = reviewable.files.map((file) => ({
        path: file.path,
        contentHash: hashSnapshotValue(file.content),
        ...(file.identity === undefined ? {} : { identity: file.identity }),
    }));
    const snapshot = createReviewSourceSnapshot(input, {
        expectedSources,
        files,
        exclusions,
        directories: directoriesFor(
            source,
            pathStatesBefore,
            rootIdentityBefore,
        ),
        ...(indexBefore === undefined
            ? {}
            : {
                  indexTreeHash: indexBefore.treeHash,
                  indexFileIdentity: indexBefore.fileIdentity,
              }),
    });
    return freezeReviewInput({ ...input, snapshot });
};

export const collectGitDiffReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "diff");

export const collectProjectReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "project");
