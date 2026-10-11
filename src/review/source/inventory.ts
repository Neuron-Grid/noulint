import {
    collectDiffPaths,
    collectIgnoredPathPolicies,
    collectIgnoredPaths,
    collectProjectPaths,
} from "@/src/git/repository.ts";
import type { collectReviewableFiles } from "@/src/review/files.ts";
import { capturePathIdentity } from "@/src/review/snapshot/filesystem.ts";
import type {
    GitIndexSnapshot,
    ReadDiffOptions,
} from "@/src/review/source/git.ts";
import { gitIdentityForPath, readDiff } from "@/src/review/source/git.ts";
import type { SourcePaths } from "@/src/type/git.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    SourceContextLimits,
} from "@/src/type/review/files.ts";
import type {
    ReviewLabels,
    ReviewSnapshotExclusion,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_SOURCE_CONTEXT_BYTES = 512 * 1024;

const DIFF_SOURCE_CONTEXT_LIMITS: SourceContextLimits = {
    maxFileBytes: MAX_FILE_BYTES,
    maxTotalBytes: MAX_TOTAL_SOURCE_CONTEXT_BYTES,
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

export const sourceStrategies: Record<ReviewSourceName, ReviewSourceStrategy> =
    {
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
                readDiff(cwd, paths, ignoredPaths, {
                    ...options,
                    cached: true,
                }),
            sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
        },
        "working-tree": gitDiffStrategy,
    };

export const inventoryFor = (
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

export const pathStatesFor = (
    root: string,
    paths: readonly string[],
    source: ReviewSourceName,
    index: GitIndexSnapshot | undefined,
) => paths.toSorted().map((path) => pathStateFor(root, path, source, index));

const stateIdentity = (states: readonly PathState[], path: string) =>
    states.find((state) => state.path === path)?.identity;

export const identityCaptureFor =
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

export const collectionState = (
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

export const assertCollectionStable = (before: unknown, after: unknown) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) {
        throw new Error(
            "Source changed while the review snapshot was being collected.",
        );
    }
};

const parseIgnorePolicies = (inventory: SourceInventory) =>
    new Map(inventory.ignorePolicies.map((policy) => [policy.path, policy]));

export const snapshotExclusions = (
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

export const directoriesFor = (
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
