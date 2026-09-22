import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type {
    ReviewFileContext,
    ReviewInput,
    ReviewLabels,
    ReviewSourceName,
} from "./type/review.ts";

export type {
    ReviewFileContext,
    ReviewInput,
    ReviewLabels,
    ReviewSourceName,
} from "./type/review.ts";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_SOURCE_CONTEXT_BYTES = 512 * 1024;

type SourcePaths = {
    changedPaths: string[];
    contextPaths: string[];
};

type SourceContextLimits = {
    maxFileBytes: number;
    maxTotalBytes: number;
};

type GitExecError = {
    code?: string;
};

type ReviewSourceStrategy = {
    labels: ReviewLabels;
    collectPaths: (cwd: string) => SourcePaths;
    readFile: (path: string, cwd: string) => Buffer | null;
    readDiff: (cwd: string) => string;
    sourceContextLimits: SourceContextLimits | null;
};

const runGit = (args: readonly string[], cwd: string): Buffer => {
    try {
        return execFileSync("git", [...args], {
            cwd,
            encoding: "buffer",
            maxBuffer: 32 * 1024 * 1024,
            stdio: ["ignore", "pipe", "pipe"],
        });
    } catch (error) {
        if ((error as GitExecError).code === "ENOENT") {
            throw new Error("Git is required but was not found in PATH.");
        }

        throw error;
    }
};

export const resolveGitRoot = (cwd: string): string => {
    let stats: ReturnType<typeof statSync>;

    try {
        stats = statSync(cwd);
    } catch (error) {
        if ((error as GitExecError).code === "ENOENT") {
            throw new Error(`Target path does not exist: ${cwd}`);
        }

        throw error;
    }

    if (!stats.isDirectory()) {
        throw new Error(`Target path is not a directory: ${cwd}`);
    }

    return runGit(["rev-parse", "--show-toplevel"], cwd)
        .toString("utf8")
        .trim();
};

const parseGitPaths = (output: Buffer): string[] =>
    output
        .toString("utf8")
        .split("\0")
        .filter((path) => path.length > 0);

const collectDiffPaths = (
    cwd: string,
    cached: boolean = false,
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

const collectProjectPaths = (cwd: string): SourcePaths => {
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

const hasSensitivePathComponent = (path: string): boolean => {
    const normalized = path.toLowerCase().replaceAll("\\", "/");
    const components = normalized.split("/");
    const basename = components.at(-1) ?? normalized;
    const hasSensitiveComponent = components.some(
        (component) =>
            component === ".env" ||
            component.startsWith(".env.") ||
            [
                ".aws",
                ".gnupg",
                ".ssh",
                "credentials",
                "secrets",
            ].includes(component),
    );

    if (
        hasSensitiveComponent ||
        basename === ".git-credentials" ||
        basename === ".netrc" ||
        basename === ".npmrc" ||
        basename === ".pypirc" ||
        basename === "credentials.json" ||
        basename === "secrets.json" ||
        basename === "id_rsa" ||
        basename === "id_ed25519"
    ) {
        return true;
    }

    return [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"].some(
        (suffix) => basename.endsWith(suffix),
    );
};

const isGeneratedOrDependencyMetadata = (path: string): boolean => {
    const normalized = path.toLowerCase().replaceAll("\\", "/");
    const components = normalized.split("/");
    const basename = components.at(-1) ?? normalized;

    return (
        [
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
        components.some((component) =>
            ["vendor", "node_modules", "dist", "build"].includes(component),
        )
    );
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
    const absolutePath = resolve(cwd, path);
    const stats = lstatSync(absolutePath);

    if (!stats.isFile() || stats.isSymbolicLink()) {
        return null;
    }

    return readFileSync(absolutePath);
};

const DIFF_SOURCE_CONTEXT_LIMITS: SourceContextLimits = {
    maxFileBytes: MAX_FILE_BYTES,
    maxTotalBytes: MAX_TOTAL_SOURCE_CONTEXT_BYTES,
};

const gitDiffStrategy: ReviewSourceStrategy = {
    labels: {
        change: "git diff",
        noChanges: "No git diff changes.",
        noReviewableChanges: "No reviewable git diff source changes.",
        noDiff: "Git diff produced no output.",
    },
    collectPaths: (cwd) => collectDiffPaths(cwd),
    readFile: readWorkingTreeFile,
    readDiff: (cwd) => runGit(["diff"], cwd).toString("utf8"),
    sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
};

const sourceStrategies: Record<ReviewSourceName, ReviewSourceStrategy> = {
    diff: gitDiffStrategy,
    project: {
        labels: {
            change: "project",
            noChanges: "No project files.",
            noReviewableChanges: "No reviewable project source files.",
            noDiff: "Project review does not use a diff.",
        },
        collectPaths: collectProjectPaths,
        readFile: readWorkingTreeFile,
        readDiff: () => "",
        sourceContextLimits: null,
    },
    staged: {
        labels: {
            change: "staged",
            noChanges: "No staged changes.",
            noReviewableChanges: "No reviewable staged source changes.",
            noDiff: "Git diff --cached produced no output.",
        },
        collectPaths: (cwd) => collectDiffPaths(cwd, true),
        readFile: readIndexFile,
        readDiff: (cwd) => runGit(["diff", "--cached"], cwd).toString("utf8"),
        sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
    },
    "working-tree": gitDiffStrategy,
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

const readSourceContext = (
    paths: readonly string[],
    contents: ReadonlyMap<string, Buffer>,
    limits: SourceContextLimits | null,
): ReviewFileContext[] => {
    const files: ReviewFileContext[] = [];
    let totalBytes = 0;

    for (const path of paths) {
        const content = contents.get(path);

        if (content === undefined) {
            continue;
        }

        if (limits !== null) {
            const remaining = limits.maxTotalBytes - totalBytes;

            if (remaining <= 0) {
                break;
            }

            if (
                content.length > limits.maxFileBytes ||
                content.length > remaining
            ) {
                files.push({
                    path,
                    content: "",
                    truncated: true,
                });
                continue;
            }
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
    const { reviewable, skippedSensitive, skippedGenerated, contents } =
        collectReviewablePaths(paths.contextPaths, cwd, strategy);

    return {
        source,
        labels: strategy.labels,
        changedPaths: paths.changedPaths,
        reviewablePaths: reviewable,
        diff: strategy.readDiff(cwd),
        sourceContext: readSourceContext(
            reviewable,
            contents,
            strategy.sourceContextLimits,
        ),
        skippedSensitive,
        skippedGenerated,
    };
};

export const collectGitDiffReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "diff");

export const collectProjectReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "project");
