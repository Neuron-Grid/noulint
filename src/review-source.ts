import {
    collectDiffPaths,
    collectIgnoredPaths,
    collectProjectPaths,
    resolveGitRoot,
    runGit,
    type SourcePaths,
} from "./git-repository.ts";
import {
    buildSourceContext,
    collectReviewableFiles,
    readWorkingTreeFile,
    type ReviewFileReader,
    type SourceContextLimits,
} from "./review-files.ts";
import { isGeneratedPath, isSensitivePath } from "./review-path-policy.ts";
import type {
    ReviewFileContext,
    ReviewInput,
    ReviewLabels,
    ReviewSourceName,
    SkippedReviewFile,
} from "./type/review.ts";

export { resolveGitRoot } from "./git-repository.ts";
export type {
    ReviewFileContext,
    ReviewInput,
    ReviewLabels,
    ReviewSourceName,
    SkippedReviewFile,
} from "./type/review.ts";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_SOURCE_CONTEXT_BYTES = 512 * 1024;

const DIFF_SOURCE_CONTEXT_LIMITS: SourceContextLimits = {
    maxFileBytes: MAX_FILE_BYTES,
    maxTotalBytes: MAX_TOTAL_SOURCE_CONTEXT_BYTES,
};

type ReviewSourceStrategy = {
    labels: ReviewLabels;
    collectPaths: (cwd: string) => SourcePaths;
    readFile: ReviewFileReader;
    readDiff: (
        cwd: string,
        paths: readonly string[],
        ignoredPaths: readonly string[],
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
    cached = false,
) =>
    paths.length === 0
        ? ""
        : runGit(
              [
                  // Avoid Git refreshing unrelated index entries by reading their contents.
                  "-c",
                  "diff.autoRefreshIndex=false",
                  "diff",
                  ...(cached ? ["--cached"] : []),
                  // Do not inspect excluded files as rename/copy similarity sources.
                  ...(ignoredPaths.length > 0 ? ["--no-renames"] : []),
                  "--",
                  ...ignoredPaths.map(
                      (path) => `:(top,exclude,literal)${path}`,
                  ),
              ],
              cwd,
          ).toString("utf8");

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
        readDiff: (cwd, paths, ignoredPaths) =>
            readDiff(cwd, paths, ignoredPaths, true),
        sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
    },
    "working-tree": gitDiffStrategy,
};

export const collectReviewInput = (
    cwd: string,
    source: ReviewSourceName,
): ReviewInput => {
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

    return {
        source,
        labels: strategy.labels,
        changedPaths,
        reviewablePaths: reviewable.files.map((file) => file.path),
        diff: strategy.readDiff(root, changedPaths, [...ignoredPaths]),
        sourceContext: buildSourceContext(
            reviewable.files,
            strategy.sourceContextLimits,
        ),
        skippedSensitive: reviewable.skippedSensitive,
        skippedGenerated: reviewable.skippedGenerated,
        skippedUnsupported: reviewable.skippedUnsupported,
    };
};

export const collectGitDiffReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "diff");

export const collectProjectReviewInput = (cwd: string): ReviewInput =>
    collectReviewInput(cwd, "project");
