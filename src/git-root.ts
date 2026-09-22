import type { GitRunner } from "./git-command.ts";

type FileSystemError = {
    code?: string;
};

type DirectoryStats = {
    isDirectory: () => boolean;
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

    return dependencies
        .runGit(["rev-parse", "--show-toplevel"], cwd)
        .toString("utf8")
        .trim();
};
