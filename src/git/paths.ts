import type {
    GitIgnorePolicy,
    GitRunner,
    SourcePaths,
} from "@/src/type/git.ts";

export type { SourcePaths } from "@/src/type/git.ts";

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

export const collectIgnoredPathPolicies = (
    paths: readonly string[],
    cwd: string,
    runGit: GitRunner,
) => {
    if (paths.length === 0) {
        return [];
    }

    let output: Buffer;
    try {
        output = runGit(
            ["check-ignore", "--no-index", "--verbose", "-z", "--stdin"],
            cwd,
            Buffer.from(`${paths.join("\0")}\0`),
        );
    } catch (error) {
        if (error instanceof Error && "status" in error && error.status === 1) {
            return [];
        }
        throw error;
    }

    const fields = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(output)
        .split("\0");
    if (fields.at(-1) === "") {
        fields.pop();
    }
    if (fields.length % 4 !== 0) {
        throw new Error("Git returned malformed ignore policy metadata.");
    }

    const policies: GitIgnorePolicy[] = [];
    for (let index = 0; index < fields.length; index += 4) {
        const source = fields[index];
        const line = Number(fields[index + 1]);
        const pattern = fields[index + 2];
        const path = fields[index + 3];
        if (
            source === undefined ||
            !Number.isSafeInteger(line) ||
            line < 1 ||
            pattern === undefined ||
            path === undefined
        ) {
            throw new Error("Git returned malformed ignore policy metadata.");
        }
        policies.push({ source, line, pattern, path });
    }
    return policies;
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

    const changedPaths = parseGitPaths(
        runGit([...baseArgs, "--name-only", "-z", "--", ...exclusions], cwd),
    );
    const contextPaths = parseGitPaths(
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
    );

    return {
        changedPaths,
        contextPaths,
        ignoredPaths,
        expectedPaths: [...new Set([...ignoredPaths, ...changedPaths])],
    };
};

export const collectProjectPaths = (
    cwd: string,
    runGit: GitRunner,
    includeIgnored = false,
): SourcePaths => {
    const deletedPaths = new Set(
        parseGitPaths(runGit(["ls-files", "--deleted", "-z"], cwd)),
    );
    const expectedPaths = [
        ...new Set(
            parseGitPaths(
                runGit(
                    [
                        "ls-files",
                        "--cached",
                        "--others",
                        ...(includeIgnored ? [] : ["--exclude-standard"]),
                        "-z",
                    ],
                    cwd,
                ),
            ).filter((path) => !deletedPaths.has(path)),
        ),
    ];
    const ignoredPaths = collectIgnoredPaths(expectedPaths, cwd, runGit);
    const ignored = new Set(ignoredPaths);
    const paths = expectedPaths.filter((path) => !ignored.has(path));

    return {
        changedPaths: paths,
        contextPaths: paths,
        ignoredPaths,
        expectedPaths,
    };
};
