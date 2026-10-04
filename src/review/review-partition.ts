import type { ReviewFileContext, ReviewInput } from "@/src/type/review.ts";

/**
 * Splits an oversized project input at the first branching directory level.
 * Files directly in that directory stay together. Flat groups are bisected;
 * a single file cannot be split without changing its contents.
 */
export const splitProjectInput = (input: ReviewInput) => {
    const files = input.sourceContext;
    if (files.length < 2) {
        return [];
    }

    const pathParts = files.map((file) => file.path.split("/"));
    const first = pathParts[0] ?? [];
    let depth = 0;
    while (
        pathParts.every(
            (parts) => parts.length > depth + 1 && parts[depth] === first[depth],
        )
    ) {
        depth += 1;
    }

    const groups = new Map<string, ReviewFileContext[]>();
    for (const file of files) {
        const parts = file.path.split("/");
        const directory = parts.length > depth + 1 ? (parts[depth] ?? "") : "";
        const group = groups.get(directory);
        if (group) {
            group.push(file);
        } else {
            groups.set(directory, [file]);
        }
    }

    const midpoint = Math.ceil(files.length / 2);
    const partitions =
        groups.size > 1
            ? [...groups.values()]
            : [files.slice(0, midpoint), files.slice(midpoint)];

    return partitions.map((sourceContext) => {
        const paths = sourceContext.map((file) => file.path);
        return {
            ...input,
            sourceContext,
            changedPaths: paths,
            reviewablePaths: paths,
        };
    });
};
