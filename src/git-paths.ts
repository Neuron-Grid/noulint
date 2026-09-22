import type { GitRunner } from "./git-command.ts";

export type SourcePaths = {
    changedPaths: string[];
    contextPaths: string[];
};

const parseGitPaths = (output: Buffer): string[] =>
    output
        .toString("utf8")
        .split("\0")
        .filter((path) => path.length > 0);

export const collectDiffPaths = (
    cwd: string,
    cached: boolean,
    runGit: GitRunner,
): SourcePaths => {
    const baseArgs = cached ? ["diff", "--cached"] : ["diff"];

    return {
        changedPaths: parseGitPaths(
            runGit([...baseArgs, "--name-only", "-z"], cwd),
        ),
        contextPaths: parseGitPaths(
            runGit(
                [...baseArgs, "--name-only", "--diff-filter=ACMR", "-z"],
                cwd,
            ),
        ),
    };
};

export const collectProjectPaths = (
    cwd: string,
    runGit: GitRunner,
): SourcePaths => {
    const deletedPaths = new Set(
        parseGitPaths(runGit(["ls-files", "--deleted", "-z"], cwd)),
    );
    const paths = [
        ...new Set(
            parseGitPaths(
                runGit(
                    [
                        "ls-files",
                        "--cached",
                        "--others",
                        "--exclude-standard",
                        "-z",
                    ],
                    cwd,
                ),
            ).filter((path) => !deletedPaths.has(path)),
        ),
    ];

    return {
        changedPaths: paths,
        contextPaths: paths,
    };
};
