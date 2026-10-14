export type GitRunner = (
    args: readonly string[],
    cwd: string,
    input?: Buffer,
) => Buffer;

export type GitIgnorePolicy = {
    path: string;
    source: string;
    line: number;
    pattern: string;
};

export type SourcePaths = {
    changedPaths: string[];
    contextPaths: string[];
    ignoredPaths: string[];
    expectedPaths?: string[];
};

export type DirectoryStats = {
    isDirectory: () => boolean;
    isFile: () => boolean;
};

export type GitRootDependencies = {
    stat: (path: string) => DirectoryStats;
    runGit: GitRunner;
};
