import {
    DEPENDENCY_EXTRACTION_METHOD,
    type SourceDependency,
} from "@/src/review/dependencies.ts";

/**
 * Static module dependencies between the plan's files. `colocated` means some
 * partition holds chunks of both files; split dependencies are not evaluated together.
 */
export type ContextDependencyCoverage = {
    method: typeof DEPENDENCY_EXTRACTION_METHOD;
    edges: readonly { from: string; to: string; colocated: boolean }[];
    splitCount: number;
};

/** Restricts snapshot dependencies to the files a plan delivers. */
export const dependenciesWithin = (
    dependencies: readonly SourceDependency[],
    sourceIds: readonly string[],
) =>
    dependencies.filter(
        ({ from, to }) =>
            sourceIds.includes(`file:${from}`) &&
            sourceIds.includes(`file:${to}`),
    );

/** Marks each dependency as co-located when one partition holds chunks of both files. */
export const dependencyCoverageFor = (
    dependencies: readonly SourceDependency[],
    partitions: readonly { chunks: readonly { path: string | null }[] }[],
): ContextDependencyCoverage => {
    const partitionsOf = (path: string) =>
        partitions.flatMap(({ chunks }, index) =>
            chunks.some((chunk) => chunk.path === path) ? [index] : [],
        );
    const edges = dependencies.map(({ from, to }) => {
        const withFrom = new Set(partitionsOf(from));
        return {
            from,
            to,
            colocated: partitionsOf(to).some((index) => withFrom.has(index)),
        };
    });
    return {
        method: DEPENDENCY_EXTRACTION_METHOD,
        edges,
        splitCount: edges.filter(({ colocated }) => !colocated).length,
    };
};
