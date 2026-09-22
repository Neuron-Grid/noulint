import {
    collectDiffPaths,
    collectProjectPaths,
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
    readDiff: (cwd: string) => string;
    sourceContextLimits: SourceContextLimits | null;
};

const readIndexFile: ReviewFileReader = (path, cwd) => ({
    kind: "content",
    content: runGit(["show", `:${path}`], cwd),
});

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

export const collectReviewInput = (
    cwd: string,
    source: ReviewSourceName,
): ReviewInput => {
    const strategy = sourceStrategies[source];
    const paths = strategy.collectPaths(cwd);
    const reviewable = collectReviewableFiles(paths.contextPaths, cwd, {
        readFile: strategy.readFile,
        isGeneratedPath,
        isSensitivePath,
    });

    return {
        source,
        labels: strategy.labels,
        changedPaths: paths.changedPaths,
        reviewablePaths: reviewable.files.map((file) => file.path),
        diff: strategy.readDiff(cwd),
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
