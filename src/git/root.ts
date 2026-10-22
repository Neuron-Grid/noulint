import { join } from "node:path";

import type { DirectoryStats, GitRootDependencies } from "@/src/git/model.ts";

export type { GitRootDependencies } from "@/src/git/model.ts";

type PathStat = { exists: true; stats: DirectoryStats } | { exists: false };

const isMissingPathError = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT";

/** Stats a path; a missing path is a result, while other failures propagate. */
const statPath = (
    stat: GitRootDependencies["stat"],
    path: string,
): PathStat => {
    try {
        return { exists: true, stats: stat(path) };
    } catch (error) {
        if (isMissingPathError(error)) return { exists: false };
        throw error;
    }
};

export const resolveGitRoot = (
    cwd: string,
    dependencies: GitRootDependencies,
): string => {
    const target = statPath(dependencies.stat, cwd);
    if (!target.exists) {
        throw new Error(`Target path does not exist: ${cwd}`);
    }
    if (!target.stats.isDirectory()) {
        throw new Error(`Target path is not a directory: ${cwd}`);
    }

    const root = dependencies
        .runGit(["rev-parse", "--show-toplevel"], cwd)
        .toString("utf8")
        .trim();
    const marker = statPath(dependencies.stat, join(root, ".git"));
    if (
        !marker.exists ||
        (!marker.stats.isDirectory() && !marker.stats.isFile())
    ) {
        throw new Error(
            "The repository root must contain a .git directory or file.",
        );
    }

    return root;
};
