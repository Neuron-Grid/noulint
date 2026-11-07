import { captureRootDirectoryIdentity } from "@/src/adapters/snapshot/node-filesystem.ts";
import { readExclusionConfiguration } from "@/src/adapters/source/configuration.ts";
import {
    captureGitIndex,
    type GitIndexSnapshot,
} from "@/src/adapters/source/git.ts";
import {
    inventoryFor,
    type SourceInventory,
} from "@/src/adapters/source/inventory.ts";
import type { ReviewInputCollectionOptions } from "@/src/adapters/source/options.ts";
import {
    type PathState,
    pathStatesFor,
} from "@/src/adapters/source/path-states.ts";
import type { sourceStrategies } from "@/src/adapters/source/strategies.ts";
import type {
    ReviewExclusionConfig,
    ReviewSourceName,
} from "@/src/audit/input.ts";
import type { ReviewDirectoryIdentity } from "@/src/audit/source-identity.ts";

export type SourceStrategy = (typeof sourceStrategies)[ReviewSourceName];

/** Git and filesystem observations from one pass; two passes bracket a snapshot. */
export type CollectionPass = {
    rootIdentity: ReviewDirectoryIdentity | undefined;
    index: GitIndexSnapshot | undefined;
    inventory: ReturnType<typeof inventoryFor>;
    pathStates: ReturnType<typeof pathStatesFor>;
    configuration: ReturnType<typeof readExclusionConfiguration>;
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
export const openCollectionPass = (request: {
    root: string;
    source: ReviewSourceName;
    strategy: SourceStrategy;
    completeContext: boolean;
    options?: ReviewInputCollectionOptions;
}): CollectionPass => {
    const { root, source, strategy, completeContext, options = {} } = request;
    const rootIdentity =
        completeContext && source !== "staged"
            ? captureRootDirectoryIdentity(root)
            : undefined;
    const index = source === "project" ? undefined : captureGitIndex(root);
    const configuration = readExclusionConfiguration({
        root,
        source,
        index,
        ...(options.exclusionOverride === undefined
            ? {}
            : { override: options.exclusionOverride }),
        ...(options.exclusionOrigin === undefined
            ? {}
            : { origin: options.exclusionOrigin }),
    });
    const inventory = inventoryFor(
        root,
        strategy,
        completeContext,
        configuration?.configuration,
    );
    const pathStates = pathStatesFor(
        root,
        inventory.expectedSources,
        source,
        index,
    );
    return { rootIdentity, index, inventory, pathStates, configuration };
};

/**
 * Re-reads the policy, inventory, index, identities, and selected diff. The
 * opening and closing root identities bracket all working-tree reads.
 */
export const closeCollectionPass = (request: {
    root: string;
    source: ReviewSourceName;
    strategy: SourceStrategy;
    previousConfiguration: ReviewExclusionConfig | undefined;
    options: ReviewInputCollectionOptions;
}) => {
    const { root, source, strategy, previousConfiguration, options } = request;
    const index = source === "project" ? undefined : captureGitIndex(root);
    const configuration = readExclusionConfiguration({
        root,
        source,
        index,
        ...(previousConfiguration === undefined
            ? {}
            : { previous: previousConfiguration }),
        ...(options.exclusionOverride === undefined
            ? {}
            : { override: options.exclusionOverride }),
        ...(options.exclusionOrigin === undefined
            ? {}
            : { origin: options.exclusionOrigin }),
    });
    const inventory = inventoryFor(
        root,
        strategy,
        true,
        configuration?.configuration,
    );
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
        {
            strictUtf8: true,
            ...((inventory.configuredExclusions?.length ?? 0) > 0
                ? { exactPaths: true }
                : {}),
        },
    );
    return {
        pass: { rootIdentity, index, inventory, pathStates, configuration },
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
    ...(inventory.exclusionConfig === undefined
        ? {}
        : { exclusionConfig: inventory.exclusionConfig }),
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
