import { join } from "node:path";

import type { GitRunner } from "@/src/git/git-command.ts";

type FileSystemError = {
    code?: string;
};

type DirectoryStats = {
    isDirectory: () => boolean;
    isFile: () => boolean;
};

export type GitRootDependencies = {
    stat: (path: string) => DirectoryStats;
    runGit: GitRunner;
};

export const resolveGitRoot = (
    cwd: string,
    dependencies: GitRootDependencies,
): string => {
    let stats: DirectoryStats;

    try {
        stats = dependencies.stat(cwd);
    } catch (error) {
        if ((error as FileSystemError).code === "ENOENT") {
            throw new Error(`Target path does not exist: ${cwd}`);
        }

        throw error;
    }

    if (!stats.isDirectory()) {
        throw new Error(`Target path is not a directory: ${cwd}`);
    }

    const root = dependencies
        .runGit(["rev-parse", "--show-toplevel"], cwd)
        .toString("utf8")
        .trim();
    let gitStats: DirectoryStats;

    try {
        gitStats = dependencies.stat(join(root, ".git"));
    } catch (error) {
        if ((error as FileSystemError).code === "ENOENT") {
            throw new Error(
                "The repository root must contain a .git directory or file.",
            );
        }

        throw error;
    }

    if (!gitStats.isDirectory() && !gitStats.isFile()) {
        throw new Error(
            "The repository root must contain a .git directory or file.",
        );
    }

    return root;
};
