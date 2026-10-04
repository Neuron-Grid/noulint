import type { ApiKeyEnvironmentVariable } from "@/src/type/api/config.ts";

export type ReviewSourceName =
    | "diff"
    | "project"
    | "staged"
    | "working-tree";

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

export type ReviewFileUnsupportedReason =
    | "not-regular-file"
    | "symbolic-link";

export type SkippedReviewFile =
    | {
          path: string;
          reason: ReviewFileUnsupportedReason;
      }
    | {
          path: string;
          reason: "read-error";
          message: string;
      };

export type ReviewInput = {
    source: ReviewSourceName;
    labels: ReviewLabels;
    changedPaths: string[];
    reviewablePaths: string[];
    diff: string;
    // Collected with the original diff when details are enabled; never sent as state.
    unanchoredDiffPaths?: string[];
    sourceContext: ReviewFileContext[];
    skippedSensitive: string[];
    skippedGenerated: string[];
    skippedUnsupported: SkippedReviewFile[];
};

export type ReviewDetailLimit = number | "all";

export type ReviewInputCollectionOptions = {
    details?: ReviewDetailLimit;
};

export type ReviewOptions = {
    cwd: string;
    apiKey?: string;
    apiKeyEnvironmentVariable?: ApiKeyEnvironmentVariable;
    apiUrl?: string;
    source: ReviewSourceName;
    details?: ReviewDetailLimit;
};
