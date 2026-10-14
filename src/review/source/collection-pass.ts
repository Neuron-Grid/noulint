import { captureRootDirectoryIdentity } from "@/src/review/snapshot/node-filesystem.ts";
import {
    captureGitIndex,
    type GitIndexSnapshot,
} from "@/src/review/source/git.ts";
import {
    inventoryFor,
    type SourceInventory,
} from "@/src/review/source/inventory.ts";
import {
    type PathState,
    pathStatesFor,
} from "@/src/review/source/path-states.ts";
import type { sourceStrategies } from "@/src/review/source/strategies.ts";
import type { ReviewDirectoryIdentity } from "@/src/type/review/files.ts";
import type { ReviewSourceName } from "@/src/type/review/source.ts";

export type SourceStrategy = (typeof sourceStrategies)[ReviewSourceName];

/** Git and filesystem observations from one pass; two passes bracket a snapshot. */
export type CollectionPass = {
    rootIdentity: ReviewDirectoryIdentity | undefined;
    index: GitIndexSnapshot | undefined;
    inventory: ReturnType<typeof inventoryFor>;
    pathStates: ReturnType<typeof pathStatesFor>;
};

/** Removes Git-ignored paths using one inventory's ignore list. */
export const withoutIgnored = (
    paths: readonly string[],
    ignoredPaths: readonly string[],
) => {
    const ignored = new Set(ignoredPaths);
    return paths.filter((path) => !ignored.has(path));
};

/** Opens a pass with the root identity first, then the index, inventory, and path states. */
export const openCollectionPass = (
    root: string,
    source: ReviewSourceName,
    strategy: SourceStrategy,
    completeContext: boolean,
): CollectionPass => {
    const rootIdentity =
        completeContext && source !== "staged"
            ? captureRootDirectoryIdentity(root)
            : undefined;
    const index = source === "project" ? undefined : captureGitIndex(root);
    const inventory = inventoryFor(root, strategy, completeContext);
    const pathStates = pathStatesFor(
        root,
        inventory.expectedSources,
        source,
        index,
    );
    return { rootIdentity, index, inventory, pathStates };
};

/**
 * Closes a complete pass in reverse order, so the root identity brackets the
 * reads, and re-reads the diff for the paths that pass observes.
 */
export const closeCollectionPass = (
    root: string,
    source: ReviewSourceName,
    strategy: SourceStrategy,
) => {
    const inventory = inventoryFor(root, strategy, true);
    const index = source === "project" ? undefined : captureGitIndex(root);
    const pathStates = pathStatesFor(
        root,
        inventory.expectedSources,
        source,
        index,
    );
    const rootIdentity =
        source === "staged" ? undefined : captureRootDirectoryIdentity(root);
    const { paths } = inventory;
    const diff = strategy.readDiff(
        root,
        withoutIgnored(paths.changedPaths, paths.ignoredPaths),
        paths.ignoredPaths,
        { strictUtf8: true },
    );
    return {
        pass: { rootIdentity, index, inventory, pathStates },
        diff,
    } satisfies { pass: CollectionPass; diff: string };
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

const stateOf = (pass: CollectionPass) =>
    collectionState(
        pass.inventory,
        pass.pathStates,
        pass.index,
        pass.rootIdentity,
    );

/** Rejects an index change between two observations of a collection without a snapshot. */
export const assertIndexUnchanged = (
    before: GitIndexSnapshot,
    after: GitIndexSnapshot,
) =>
    assertCollectionStable(
        { treeHash: before.treeHash, fileIdentity: before.fileIdentity },
        { treeHash: after.treeHash, fileIdentity: after.fileIdentity },
    );

/** Rejects any difference between the opening and closing observations of a snapshot. */
export const assertSourcesUnchanged = (
    before: { pass: CollectionPass; diff: string },
    after: { pass: CollectionPass; diff: string },
) => {
    assertCollectionStable(stateOf(before.pass), stateOf(after.pass));
    if (before.diff !== after.diff) {
        throw new Error(
            "Source diff changed while the review snapshot was being collected.",
        );
    }
};
