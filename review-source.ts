import { lstatSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_SOURCE_CONTEXT_BYTES = 512 * 1024;
const DIFF_CONTEXT_LINES = 80;

export type ReviewSourceName = "staged" | "working-tree";

export type ReviewFileContext = {
    path: string;
    content: string;
    truncated: boolean;
};

export type ReviewLabels = {
    change: string;
    noChanges: string;
    noReviewableChanges: string;
    noDiff: string;
};

export type ReviewInput = {
    source: ReviewSourceName;
    labels: ReviewLabels;
    changedPaths: string[];
    reviewablePaths: string[];
    diff: string;
    sourceContext: ReviewFileContext[];
    skippedSensitive: string[];
    skippedGenerated: string[];
};

type SourcePaths = {
    paths: string[];
    untracked: ReadonlySet<string>;
};

type GitExecError = {
    status?: number;
    stdout?: unknown;
};

type ReviewSourceStrategy = {
    labels: ReviewLabels;
    collectPaths: (cwd: string) => SourcePaths;
    readFile: (path: string, cwd: string) => Buffer | null;
    diffForPath: (
        path: string,
        cwd: string,
        untracked: ReadonlySet<string>,
    ) => string;
};

const runGit = (args: readonly string[], cwd: string): Buffer =>
    execFileSync("git", [...args], {
        cwd,
        encoding: "buffer",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
    });

export const resolveGitRoot = (cwd: string): string =>
    runGit(["rev-parse", "--show-toplevel"], cwd).toString("utf8").trim();

const parseGitPaths = (output: Buffer): string[] =>
    output
        .toString("utf8")
        .split("\0")
        .filter((path) => path.length > 0);

const collectStagedPaths = (cwd: string): SourcePaths => ({
    paths: parseGitPaths(
        runGit(
            [
                "diff",
                "--cached",
                "--name-only",
                "--diff-filter=ACMR",
                "-z",
            ],
            cwd,
        ),
    ),
    untracked: new Set<string>(),
});

const collectWorkingTreePaths = (cwd: string): SourcePaths => {
    const tracked = parseGitPaths(
        runGit(
            [
                "diff",
                "HEAD",
                "--name-only",
                "--diff-filter=ACMR",
                "-z",
            ],
            cwd,
        ),
    );
    const untracked = parseGitPaths(
        runGit(["ls-files", "--others", "--exclude-standard", "-z"], cwd),
    );

    return {
        paths: [...new Set([...tracked, ...untracked])],
        untracked: new Set(untracked),
    };
};

const hasSensitivePathComponent = (path: string): boolean => {
    const normalized = path.toLowerCase().replaceAll("\\", "/");
    const basename = normalized.split("/").at(-1) ?? normalized;

    if (
        basename === ".env" ||
        basename.startsWith(".env.") ||
        basename === "credentials" ||
        basename === "credentials.json" ||
        basename === "secrets" ||
        basename === "secrets.json" ||
        basename === "id_rsa" ||
        basename === "id_ed25519"
    ) {
        return true;
    }

    return [
        ".pem",
        ".key",
        ".p12",
        ".pfx",
        ".jks",
        ".keystore",
    ].some((suffix) => basename.endsWith(suffix));
};

const isGeneratedOrDependencyMetadata = (path: string): boolean => {
    const normalized = path.toLowerCase().replaceAll("\\", "/");
    const basename = normalized.split("/").at(-1) ?? normalized;

    return [
        "bun.lock",
        "bun.lockb",
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "cargo.lock",
        "poetry.lock",
        "uv.lock",
        "composer.lock",
        "gemfile.lock",
    ].includes(basename) ||
        basename.endsWith(".min.js") ||
        basename.endsWith(".min.css") ||
        normalized.includes("/vendor/") ||
        normalized.includes("/node_modules/") ||
        normalized.includes("/dist/") ||
        normalized.includes("/build/");
};

const looksBinary = (buffer: Buffer): boolean => buffer.includes(0);

const readIndexFile = (path: string, cwd: string): Buffer | null => {
    try {
        return runGit(["show", `:${path}`], cwd);
    } catch {
        return null;
    }
};

const readWorkingTreeFile = (path: string, cwd: string): Buffer | null => {
    try {
        const absolutePath = resolve(cwd, path);
        const stats = lstatSync(absolutePath);

        if (!stats.isFile() || stats.isSymbolicLink()) {
            return null;
        }

        return readFileSync(absolutePath);
    } catch {
        return null;
    }
};

const expectedNoIndexDiffOutput = (error: unknown): Buffer | null => {
    if (typeof error !== "object" || error === null) {
        return null;
    }

    const gitError = error as GitExecError;

    return gitError.status === 1 && Buffer.isBuffer(gitError.stdout)
        ? gitError.stdout
        : null;
};

const stagedDiffForPath = (path: string, cwd: string): string =>
    runGit(
        [
            "diff",
            "--cached",
            "--no-ext-diff",
            `--unified=${DIFF_CONTEXT_LINES}`,
            "--diff-filter=ACMR",
            "--",
            path,
        ],
        cwd,
    ).toString("utf8");

const untrackedDiffForPath = (path: string, cwd: string): string => {
    try {
        return runGit(
            [
                "diff",
                "--no-index",
                "--no-ext-diff",
                `--unified=${DIFF_CONTEXT_LINES}`,
                "--",
                "/dev/null",
                path,
            ],
            cwd,
        ).toString("utf8");
    } catch (error) {
        const output = expectedNoIndexDiffOutput(error);

        if (output !== null) {
            return output.toString("utf8");
        }

        throw error;
    }
};

const workingTreeDiffForPath = (
    path: string,
    cwd: string,
    untracked: ReadonlySet<string>,
): string =>
    untracked.has(path)
        ? untrackedDiffForPath(path, cwd)
        : runGit(
              [
                  "diff",
                  "HEAD",
                  "--no-ext-diff",
                  `--unified=${DIFF_CONTEXT_LINES}`,
                  "--diff-filter=ACMR",
                  "--",
                  path,
              ],
              cwd,
          ).toString("utf8");

const sourceStrategies: Record<ReviewSourceName, ReviewSourceStrategy> = {
    staged: {
        labels: {
            change: "staged",
            noChanges: "No staged changes.",
            noReviewableChanges: "No reviewable staged source changes.",
            noDiff: "No reviewable staged diff.",
        },
        collectPaths: collectStagedPaths,
        readFile: readIndexFile,
        diffForPath: (path, cwd) => stagedDiffForPath(path, cwd),
    },
    "working-tree": {
        labels: {
            change: "working-tree",
            noChanges: "No working-tree changes.",
            noReviewableChanges: "No reviewable working-tree source changes.",
            noDiff: "No reviewable working-tree diff.",
        },
        collectPaths: collectWorkingTreePaths,
        readFile: readWorkingTreeFile,
        diffForPath: workingTreeDiffForPath,
    },
};

const collectReviewablePaths = (
    paths: readonly string[],
    cwd: string,
    strategy: ReviewSourceStrategy,
): {
    reviewable: string[];
    skippedSensitive: string[];
    skippedGenerated: string[];
    contents: ReadonlyMap<string, Buffer>;
} => {
    const reviewable: string[] = [];
    const skippedSensitive: string[] = [];
    const skippedGenerated: string[] = [];
    const contents = new Map<string, Buffer>();

    for (const path of paths) {
        if (hasSensitivePathComponent(path)) {
            skippedSensitive.push(path);
            continue;
        }

        if (isGeneratedOrDependencyMetadata(path)) {
            skippedGenerated.push(path);
            continue;
        }

        const content = strategy.readFile(path, cwd);

        if (content === null || looksBinary(content)) {
            skippedGenerated.push(path);
            continue;
        }

        reviewable.push(path);
        contents.set(path, content);
    }

    return {
        reviewable,
        skippedSensitive,
        skippedGenerated,
        contents,
    };
};

const buildDiff = (
    paths: readonly string[],
    cwd: string,
    strategy: ReviewSourceStrategy,
    untracked: ReadonlySet<string>,
): string =>
    paths
        .map((path) => strategy.diffForPath(path, cwd, untracked))
        .filter((diff) => diff.length > 0)
        .join("\n");

const readSourceContext = (
    paths: readonly string[],
    contents: ReadonlyMap<string, Buffer>,
): ReviewFileContext[] => {
    const files: ReviewFileContext[] = [];
    let totalBytes = 0;

    for (const path of paths) {
        const content = contents.get(path);

        if (content === undefined) {
            continue;
        }

        const remaining = MAX_TOTAL_SOURCE_CONTEXT_BYTES - totalBytes;

        if (remaining <= 0) {
            break;
        }

        if (content.length > MAX_FILE_BYTES || content.length > remaining) {
            files.push({
                path,
                content: "",
                truncated: true,
            });
            continue;
        }

        files.push({
            path,
            content: content.toString("utf8"),
            truncated: false,
        });

        totalBytes += content.length;
    }

    return files;
};

export const collectReviewInput = (
    cwd: string,
    source: ReviewSourceName,
): ReviewInput => {
    const strategy = sourceStrategies[source];
    const paths = strategy.collectPaths(cwd);
    const {
        reviewable,
        skippedSensitive,
        skippedGenerated,
        contents,
    } = collectReviewablePaths(paths.paths, cwd, strategy);

    return {
        source,
        labels: strategy.labels,
        changedPaths: paths.paths,
        reviewablePaths: reviewable,
        diff: buildDiff(reviewable, cwd, strategy, paths.untracked),
        sourceContext: readSourceContext(reviewable, contents),
        skippedSensitive,
        skippedGenerated,
    };
};
