import type { ReviewConnectionOptions } from "@/src/type/api/config.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    ReviewFileVersionIdentity,
} from "@/src/type/review/files.ts";
import type { ReviewOutput } from "@/src/type/review/report.ts";
import type { Fetch } from "@/src/type/review/request.ts";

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
    path: ".noulint.json";
    exclude: readonly string[];
    contentHash: string;
    identity: ReviewFileIdentity;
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

export type ReviewInputCollectionOptions = {
    details?: ReviewDetailLimit;
    /** Retain all collected source bytes and attach an immutable source snapshot. */
    completeContext?: boolean;
    /**
     * The `GIT_EXTERNAL_DIFF` value inherited by Git subprocesses. Only a
     * non-complete detail collection uses Git's configurable diff, so only it
     * needs this to mark driver-generated diffs as unanchored; absent means unset.
     */
    gitExternalDiff?: string;
};

export type ReviewOptions = ReviewConnectionOptions & {
    cwd: string;
    source: ReviewSourceName;
    details?: ReviewDetailLimit;
    /** Optional new certificate bundle path; never overwritten. */
    certificatePath?: string;
    experimentalOptIn?: boolean;
    /** Receives every report line; defaults to the matching console method. */
    output?: ReviewOutput;
    /** HTTP transport for provider requests; defaults to the global fetch. */
    fetch?: Fetch;
};
