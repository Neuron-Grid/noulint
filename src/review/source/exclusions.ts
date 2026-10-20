import type { collectReviewableFiles } from "@/src/review/files.ts";
import type { SourceInventory } from "@/src/review/source/inventory.ts";
import {
    type PathState,
    stateIdentity,
} from "@/src/review/source/path-states.ts";
import type {
    ReviewSnapshotExclusion,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

const parseIgnorePolicies = (inventory: SourceInventory) =>
    new Map(inventory.ignorePolicies.map((policy) => [policy.path, policy]));

/** Every ignored path is excluded with the Git ignore policy that matched it. */
const ignoredExclusions = (
    inventory: SourceInventory,
    states: readonly PathState[],
) => {
    const policies = parseIgnorePolicies(inventory);
    const configured = new Set(
        inventory.configuredExclusions?.map(({ path }) => path),
    );
    return [...new Set(inventory.paths.ignoredPaths)]
        .filter((path) => !configured.has(path))
        .map((path): ReviewSnapshotExclusion => {
            const policy = policies.get(path);
            if (policy === undefined) {
                throw new Error(
                    "Git ignore policy changed while collecting the snapshot.",
                );
            }
            const identity = stateIdentity(states, path);
            return {
                path,
                reason: "gitignore",
                policy: {
                    source: policy.source,
                    line: policy.line,
                    pattern: policy.pattern,
                },
                ...(identity === undefined ? {} : { identity }),
            };
        });
};

/**
 * Classifies every expected source exactly once: collected files and their
 * exclusions, Git-ignored paths, and, in diff modes, changed paths that exist
 * only in the diff. Any remaining path throws.
 */
export const snapshotExclusions = (
    source: ReviewSourceName,
    inventory: SourceInventory,
    reviewable: Pick<
        ReturnType<typeof collectReviewableFiles>,
        "exclusions"
    > & {
        files: readonly { path: string }[];
    },
    states: readonly PathState[],
) => {
    const exclusions = [
        ...reviewable.exclusions,
        ...ignoredExclusions(inventory, states),
        ...(inventory.configuredExclusions ?? []).map((exclusion) => {
            const identity = stateIdentity(states, exclusion.path);
            return {
                ...exclusion,
                ...(identity === undefined ? {} : { identity }),
            };
        }),
    ];
    const classified = new Set([
        ...reviewable.files.map(({ path }) => path),
        ...exclusions.map(({ path }) => path),
    ]);
    const diffOnly = inventory.expectedSources
        .filter((path) => !classified.has(path))
        .map((path): ReviewSnapshotExclusion => {
            if (
                source === "project" ||
                inventory.paths.contextPaths.includes(path)
            ) {
                throw new Error(
                    "A source path was not classified during collection.",
                );
            }
            const identity = stateIdentity(states, path);
            return {
                path,
                reason: "diff-only",
                ...(identity === undefined ? {} : { identity }),
            };
        });
    return [...exclusions, ...diffOnly];
};
