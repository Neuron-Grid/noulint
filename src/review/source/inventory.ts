import {
    collectIgnoredPathPolicies,
    collectIgnoredPaths,
} from "@/src/git/repository.ts";
import type { ReviewSourceStrategy } from "@/src/review/source/strategies.ts";
import type { SourcePaths } from "@/src/type/git.ts";

export type SourceInventory = {
    paths: SourcePaths;
    expectedSources: string[];
    ignorePolicies: ReturnType<typeof collectIgnoredPathPolicies>;
};

/** Paths of the expected sources, with every Git-ignored path removed from the review paths. */
const expectedPathsFor = (
    collectedPaths: SourcePaths,
    additionalIgnored: readonly string[],
) => {
    const ignoredPaths = [
        ...new Set([...collectedPaths.ignoredPaths, ...additionalIgnored]),
    ];
    const ignored = new Set(ignoredPaths);
    const expectedSources = [
        ...new Set([
            ...(collectedPaths.expectedPaths ?? [
                ...collectedPaths.changedPaths,
                ...collectedPaths.ignoredPaths,
            ]),
            ...additionalIgnored,
        ]),
    ];
    const paths: SourcePaths = {
        ...collectedPaths,
        changedPaths: collectedPaths.changedPaths.filter(
            (path) => !ignored.has(path),
        ),
        contextPaths: collectedPaths.contextPaths.filter(
            (path) => !ignored.has(path),
        ),
        ignoredPaths,
        expectedPaths: expectedSources,
    };
    return { paths, expectedSources };
};

/** The ignore policy behind each ignored path, in path, source, and line order. */
const sortedIgnorePolicies = (ignoredPaths: readonly string[], cwd: string) =>
    collectIgnoredPathPolicies(ignoredPaths, cwd).toSorted(
        (left, right) =>
            left.path.localeCompare(right.path) ||
            left.source.localeCompare(right.source) ||
            left.line - right.line,
    );

export const inventoryFor = (
    cwd: string,
    strategy: ReviewSourceStrategy,
    completeContext: boolean,
): SourceInventory => {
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
    const { paths, expectedSources } = expectedPathsFor(
        collectedPaths,
        additionalIgnored,
    );
    const ignorePolicies = completeContext
        ? sortedIgnorePolicies(paths.ignoredPaths, cwd)
        : [];
    return { paths, expectedSources, ignorePolicies };
};
