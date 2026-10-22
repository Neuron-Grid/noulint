import type {
    GitIgnorePolicy,
    GitRunner,
    SourcePaths,
} from "@/src/git/model.ts";

export type { SourcePaths } from "@/src/git/model.ts";

const decodeGitOutput = (output: Buffer) =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(output)
        .split("\0");

const parseGitPaths = (output: Buffer): string[] =>
    decodeGitOutput(output).filter((path) => path.length > 0);

const isNoMatchExit = (error: unknown) =>
    error instanceof Error && "status" in error && error.status === 1;

/** Runs `git check-ignore` over the paths on standard input. */
const checkIgnore = (
    paths: readonly string[],
    cwd: string,
    runGit: GitRunner,
    options: readonly string[],
) => {
    try {
        return runGit(
            ["check-ignore", "--no-index", ...options, "-z", "--stdin"],
            cwd,
            Buffer.from(`${paths.join("\0")}\0`),
        );
    } catch (error) {
        // Gitのcheck-ignoreは、無視対象のパスがない場合に終了コード1を返します。
        if (isNoMatchExit(error)) return Buffer.alloc(0);
        throw error;
    }
};

const MALFORMED_POLICY = "Git returned malformed ignore policy metadata.";

/** Parses verbose check-ignore records: source, line, pattern, and path per record. */
const parseIgnorePolicies = (output: Buffer): GitIgnorePolicy[] => {
    const decoded = decodeGitOutput(output);
    const fields = decoded.at(-1) === "" ? decoded.slice(0, -1) : decoded;
    if (fields.length % 4 !== 0) {
        throw new Error(MALFORMED_POLICY);
    }
    return Array.from({ length: fields.length / 4 }, (_, record) => {
        const [source, lineField, pattern, path] = fields.slice(
            record * 4,
            record * 4 + 4,
        );
        const line = Number(lineField);
        if (
            source === undefined ||
            !Number.isSafeInteger(line) ||
            line < 1 ||
            pattern === undefined ||
            path === undefined
        ) {
            throw new Error(MALFORMED_POLICY);
        }
        return { source, line, pattern, path };
    });
};

export const collectIgnoredPaths = (
    paths: readonly string[],
    cwd: string,
    runGit: GitRunner,
) =>
    paths.length === 0
        ? []
        : parseGitPaths(checkIgnore(paths, cwd, runGit, []));

export const collectIgnoredPathPolicies = (
    paths: readonly string[],
    cwd: string,
    runGit: GitRunner,
) =>
    paths.length === 0
        ? []
        : parseIgnorePolicies(checkIgnore(paths, cwd, runGit, ["--verbose"]));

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
