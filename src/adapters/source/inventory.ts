import type { ReviewSourceStrategy } from "@/src/adapters/source/strategies.ts";
import { configuredExclusionIndex } from "@/src/audit/exclusion-policy.ts";
import type {
    ReviewConfiguredExclusion,
    ReviewExclusionConfig,
} from "@/src/audit/input.ts";
import type { SourcePaths } from "@/src/git/model.ts";
import {
    collectIgnoredPathPolicies,
    collectIgnoredPaths,
} from "@/src/git/repository.ts";

export type SourceInventory = {
    paths: SourcePaths;
    expectedSources: string[];
    ignorePolicies: ReturnType<typeof collectIgnoredPathPolicies>;
    configuredExclusions?: readonly ReviewConfiguredExclusion[];
    exclusionConfig?: ReviewExclusionConfig;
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
    exclusionConfig: ReviewExclusionConfig | undefined,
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
    const { paths: gitPaths, expectedSources } = expectedPathsFor(
        collectedPaths,
        additionalIgnored,
    );
    const ignorePolicies = completeContext
        ? sortedIgnorePolicies(gitPaths.ignoredPaths, cwd)
        : [];
    if (exclusionConfig === undefined) {
        return { paths: gitPaths, expectedSources, ignorePolicies };
    }
    const gitIgnored = new Set(gitPaths.ignoredPaths);
    const configuredExclusions = expectedSources.flatMap((path) => {
        const position = configuredExclusionIndex(
            path,
            exclusionConfig.exclude,
        );
        return gitIgnored.has(path) || position < 0
            ? []
            : [
                  {
                      path,
                      reason: "configured" as const,
                      detail: `${exclusionConfig.source === "repository" ? ".noulint/config.toml" : exclusionConfig.source === "user" ? "user config.toml" : "explicit exclusion"}#/exclude/${position}`,
                  },
              ];
    });
    const excluded = new Set(configuredExclusions.map(({ path }) => path));
    const paths = {
        ...gitPaths,
        changedPaths: gitPaths.changedPaths.filter(
            (path) => !excluded.has(path),
        ),
        contextPaths: gitPaths.contextPaths.filter(
            (path) => !excluded.has(path),
        ),
        ignoredPaths: [...gitPaths.ignoredPaths, ...excluded],
    };
    return {
        paths,
        expectedSources,
        ignorePolicies,
        configuredExclusions,
        exclusionConfig,
    };
};
