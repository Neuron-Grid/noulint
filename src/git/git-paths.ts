import type { GitRunner } from "@/src/git/git-command.ts";

export type SourcePaths = {
    changedPaths: string[];
    contextPaths: string[];
    ignoredPaths: string[];
};

const parseGitPaths = (output: Buffer): string[] =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(output)
        .split("\0")
        .filter((path) => path.length > 0);

export const collectIgnoredPaths = (
    paths: readonly string[],
    cwd: string,
    runGit: GitRunner,
) => {
    if (paths.length === 0) {
        return [];
    }

    try {
        return parseGitPaths(
            runGit(
                ["check-ignore", "--no-index", "-z", "--stdin"],
                cwd,
                Buffer.from(`${paths.join("\0")}\0`),
            ),
        );
    } catch (error) {
        // Gitのcheck-ignoreは、無視対象のパスがない場合に終了コード1を返します。
        if (error instanceof Error && "status" in error && error.status === 1) {
            return [];
        }

        throw error;
    }
};

export const collectDiffPaths = (
    cwd: string,
    cached: boolean,
    runGit: GitRunner,
): SourcePaths => {
    // Gitが作業ツリーの内容を読む前に、無視対象のパスをインデックスから抽出して除外します。
    const ignoredPaths = parseGitPaths(
        runGit(
            ["ls-files", "--cached", "--ignored", "--exclude-standard", "-z"],
            cwd,
        ),
    );
    const exclusions = ignoredPaths.map(
        (path) => `:(top,exclude,literal)${path}`,
    );
    // 類似度の判定でファイル内容を読まないようにし、名前変更前後のパスを列挙します。
    const baseArgs = [
        "-c",
        "diff.autoRefreshIndex=false",
        "diff",
        ...(cached ? ["--cached"] : []),
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
    ];

    return {
        changedPaths: parseGitPaths(
            runGit(
                [...baseArgs, "--name-only", "-z", "--", ...exclusions],
                cwd,
            ),
        ),
        contextPaths: parseGitPaths(
            runGit(
                [
                    ...baseArgs,
                    "--name-only",
                    "--diff-filter=ACM",
                    "-z",
                    "--",
                    ...exclusions,
                ],
                cwd,
            ),
        ),
        ignoredPaths,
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
        ignoredPaths: [],
    };
};
