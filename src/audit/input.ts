import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    ReviewFileVersionIdentity,
} from "@/src/audit/source-identity.ts";

export type ReviewSourceName = "diff" | "project" | "staged" | "working-tree";

/** Line range of a planned context partition; absent when the whole file is supplied. */
export type ReviewFileSegment = {
    startLine: number;
    endLine: number;
    totalLines: number;
};

export type ReviewFileContext = {
    path: string;
    content: string;
    truncated: boolean;
    segment?: ReviewFileSegment;
};

export type ReviewLabels = {
    change: string;
    noChanges: string;
    noReviewableChanges: string;
    noDiff: string;
};

export type ReviewFileUnsupportedReason = "not-regular-file" | "symbolic-link";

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

export type ReviewSnapshotExclusion = {
    path: string;
    reason:
        | "gitignore"
        | "configured"
        | "sensitive"
        | "generated"
        | "binary"
        | "unsupported"
        | "read-error"
        | "diff-only";
    policy?: { source: string; line: number; pattern: string };
    detail?: string;
    identity?: ReviewFileIdentity;
    contentHash?: string;
};

export type ReviewConfiguredExclusion = {
    path: string;
    reason: "configured";
    detail: string;
};

/** The exact repository exclusion policy used by a collected snapshot. */
export type ReviewExclusionConfig = {
    source?: "repository" | "user" | "explicit";
    path?: ".noulint/config.toml" | ".noulint.json";
    exclude: readonly string[];
    contentHash: string;
    identity?: ReviewFileIdentity;
};

export type ReviewSourceSnapshot = {
    version: 1;
    source: ReviewSourceName;
    expectedSources: readonly string[];
    files: readonly {
        path: string;
        contentHash: string;
        identity: ReviewFileIdentity;
    }[];
    exclusions: readonly ReviewSnapshotExclusion[];
    directories: readonly ReviewDirectoryIdentity[];
    diffHash: string;
    indexTreeHash?: string;
    indexFileIdentity?: ReviewFileVersionIdentity;
    exclusionConfig?: ReviewExclusionConfig;
    inputHash: string;
    hash: string;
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
    configuredExclusions?: readonly ReviewConfiguredExclusion[];
    snapshot?: ReviewSourceSnapshot;
};

export type ReviewDetailLimit = number | "all";
