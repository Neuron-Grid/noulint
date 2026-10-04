export type GitRunner = (
    args: readonly string[],
    cwd: string,
    input?: Buffer,
) => Buffer;

export type SourcePaths = {
    changedPaths: string[];
    contextPaths: string[];
    ignoredPaths: string[];
};

export type DirectoryStats = {
    isDirectory: () => boolean;
    isFile: () => boolean;
};

export type GitRootDependencies = {
    stat: (path: string) => DirectoryStats;
    runGit: GitRunner;
};
