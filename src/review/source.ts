import {
    collectDiffPaths,
    collectIgnoredPaths,
    collectProjectPaths,
    resolveGitRoot,
    runGit,
} from "@/src/git/repository.ts";
import {
    buildSourceContext,
    collectReviewableFiles,
    readWorkingTreeFile,
} from "@/src/review/files.ts";
import { isGeneratedPath, isSensitivePath } from "@/src/review/path-policy.ts";
import type { SourcePaths } from "@/src/type/git.ts";
import type {
    ReviewFileReader,
    SourceContextLimits,
} from "@/src/type/review/files.ts";
import type {
    ReviewInput,
    ReviewInputCollectionOptions,
    ReviewLabels,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

export { resolveGitRoot } from "@/src/git/repository.ts";
export type {
    ReviewFileContext,
    ReviewInput,
    ReviewLabels,
    ReviewSourceName,
    SkippedReviewFile,
} from "@/src/type/review/source.ts";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_SOURCE_CONTEXT_BYTES = 512 * 1024;

const DIFF_SOURCE_CONTEXT_LIMITS: SourceContextLimits = {
    maxFileBytes: MAX_FILE_BYTES,
    maxTotalBytes: MAX_TOTAL_SOURCE_CONTEXT_BYTES,
};

type ReadDiffOptions = {
    cached?: boolean;
    strictUtf8?: boolean;
};

type ReviewSourceStrategy = {
    labels: ReviewLabels;
    collectPaths: (cwd: string) => SourcePaths;
    readFile: ReviewFileReader;
    readDiff: (
        cwd: string,
        paths: readonly string[],
        ignoredPaths: readonly string[],
        options: ReadDiffOptions,
    ) => string;
    sourceContextLimits: SourceContextLimits | null;
};

const readIndexFile: ReviewFileReader = (path, cwd) => ({
    kind: "content",
    content: runGit(["show", `:${path}`], cwd),
});

const readDiff = (
    cwd: string,
    paths: readonly string[],
    ignoredPaths: readonly string[],
    options: ReadDiffOptions = {},
) => {
    if (paths.length === 0) return "";

    const output = runGit(
        [
            // Gitが無関係なファイルの内容を読んでインデックスを更新するのを防ぎます。
            "-c",
            "diff.autoRefreshIndex=false",
            "diff",
            ...(options.strictUtf8 ? ["--no-ext-diff", "--no-textconv"] : []),
            ...(options.cached ? ["--cached"] : []),
            // 名前変更やコピーの類似度を判定する際も、除外したファイルは読みません。
            ...(ignoredPaths.length > 0 ? ["--no-renames"] : []),
            "--",
            ...ignoredPaths.map(
                (path) => `:(top,exclude,literal)${path}`,
            ),
        ],
        cwd,
    );

    return options.strictUtf8
        ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(output)
        : output.toString("utf8");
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
    readDiff,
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
        readDiff: (cwd, paths, ignoredPaths, options) =>
            readDiff(cwd, paths, ignoredPaths, { ...options, cached: true }),
        sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
    },
    "working-tree": gitDiffStrategy,
};

const collectUnanchoredDiffPaths = (cwd: string, paths: readonly string[]) => {
    if (paths.length === 0) return [];

    if (process.env["GIT_EXTERNAL_DIFF"] !== undefined) return [...paths];
    try {
        if (runGit(["config", "--get", "diff.external"], cwd).length > 0) {
            return [...paths];
        }
    } catch (error) {
        if (!(error instanceof Error && "status" in error && error.status === 1)) {
            throw error;
        }
    }

    const attributes = runGit(
        ["check-attr", "-z", "--stdin", "diff"],
        cwd,
        Buffer.from(`${paths.join("\0")}\0`),
    )
        .toString("utf8")
        .split("\0");
    const unanchored: string[] = [];
    for (let index = 0; index + 2 < attributes.length; index += 3) {
        const path = attributes[index];
        const driver = attributes[index + 2];
        // A named driver may transform lines or replace the diff entirely. Its
        // unified-diff syntax alone cannot prove a mapping back to source lines.
        const namedDriver = driver !== "unspecified" && driver !== "set" && driver !== "unset";
        if (path !== undefined && namedDriver) {
            unanchored.push(path);
        }
    }
    return unanchored;
};

/** Collects one input snapshot; enabled details also retain diff-mapping metadata. */
export const collectReviewInput = (
    cwd: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions = {},
) => {
    const root = resolveGitRoot(cwd);
    const strategy = sourceStrategies[source];
    const paths = strategy.collectPaths(root);
    const ignoredPaths = new Set([
        ...paths.ignoredPaths,
        ...collectIgnoredPaths(
            [...new Set([...paths.changedPaths, ...paths.contextPaths])],
            root,
        ),
    ]);
    const changedPaths = paths.changedPaths.filter(
        (path) => !ignoredPaths.has(path),
    );
    const contextPaths = paths.contextPaths.filter(
        (path) => !ignoredPaths.has(path),
    );
    const reviewable = collectReviewableFiles(contextPaths, root, {
        readFile: strategy.readFile,
        isGeneratedPath,
        isSensitivePath,
    });

    const strictUtf8 = options.completeContext === true;
    const captureDiffLocations =
        source !== "project" && options.details !== undefined && options.details !== 0;
    const locationMetadata = captureDiffLocations
        ? {
              unanchoredDiffPaths: strictUtf8
                  ? []
                  : collectUnanchoredDiffPaths(root, changedPaths),
          }
        : {};

    return {
        source,
        labels: strategy.labels,
        changedPaths,
        reviewablePaths: reviewable.files.map((file) => file.path),
        diff: strategy.readDiff(root, changedPaths, [...ignoredPaths], {
            strictUtf8,
        }),
        ...locationMetadata,
        sourceContext: buildSourceContext(
            reviewable.files,
            options.completeContext ? null : strategy.sourceContextLimits,
            { strictUtf8 },
        ),
        skippedSensitive: reviewable.skippedSensitive,
        skippedGenerated: reviewable.skippedGenerated,
        skippedUnsupported: reviewable.skippedUnsupported,
    } satisfies ReviewInput;
};

export const collectGitDiffReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "diff");

export const collectProjectReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "project");
