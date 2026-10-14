import { collectDiffPaths, collectProjectPaths } from "@/src/git/repository.ts";
import { type ReadDiffOptions, readDiff } from "@/src/review/source/git.ts";
import type { SourcePaths } from "@/src/type/git.ts";
import type { SourceContextLimits } from "@/src/type/review/files.ts";
import type {
    ReviewLabels,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_SOURCE_CONTEXT_BYTES = 512 * 1024;

const DIFF_SOURCE_CONTEXT_LIMITS: SourceContextLimits = {
    maxFileBytes: MAX_FILE_BYTES,
    maxTotalBytes: MAX_TOTAL_SOURCE_CONTEXT_BYTES,
};

export type ReviewSourceStrategy = {
    labels: ReviewLabels;
    collectPaths: (cwd: string, includeIgnored: boolean) => SourcePaths;
    readDiff: (
        cwd: string,
        paths: readonly string[],
        ignoredPaths: readonly string[],
        options: ReadDiffOptions,
    ) => string;
    sourceContextLimits: SourceContextLimits | null;
};

const gitDiffStrategy: ReviewSourceStrategy = {
    labels: {
        change: "git diff",
        noChanges: "No git diff changes.",
        noReviewableChanges: "No reviewable git diff source changes.",
        noDiff: "Git diff produced no output.",
    },
    collectPaths: (cwd) => collectDiffPaths(cwd),
    readDiff,
    sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
};

export const sourceStrategies: Record<ReviewSourceName, ReviewSourceStrategy> =
    {
        diff: gitDiffStrategy,
        project: {
            labels: {
                change: "project",
                noChanges: "No project files.",
                noReviewableChanges: "No reviewable project source files.",
                noDiff: "Project review does not use a diff.",
            },
            collectPaths: (cwd, includeIgnored) =>
                collectProjectPaths(cwd, includeIgnored),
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
            readDiff: (cwd, paths, ignoredPaths, options) =>
                readDiff(cwd, paths, ignoredPaths, {
                    ...options,
                    cached: true,
                }),
            sourceContextLimits: DIFF_SOURCE_CONTEXT_LIMITS,
        },
        "working-tree": gitDiffStrategy,
    };
