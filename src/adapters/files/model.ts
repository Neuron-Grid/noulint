import type {
    ReviewFileUnsupportedReason,
    SkippedReviewFile,
} from "@/src/audit/input.ts";
import type { ReviewableFile } from "@/src/audit/source-content.ts";
import type {
    ReviewFileIdentity,
    ReviewFileVersionIdentity,
} from "@/src/audit/source-identity.ts";

export type SnapshotFileStats = {
    [Key in keyof ReviewFileVersionIdentity]: bigint;
} & {
    isFile: () => boolean;
    isSymbolicLink: () => boolean;
    isDirectory: () => boolean;
};

export type SnapshotFileSystem = {
    resolveRoot: (root: string) => string;
    lstat: (path: string) => SnapshotFileStats;
    openNoFollow: (path: string) => number;
    fstat: (descriptor: number) => SnapshotFileStats;
    read: (descriptor: number) => Buffer;
    close: (descriptor: number) => void;
};

export type ReviewFileExclusion = {
    path: string;
    reason: "sensitive" | "generated" | "binary" | "unsupported" | "read-error";
    detail?: string;
    identity?: ReviewFileIdentity;
    contentHash?: string;
};

export type ReviewableFiles = {
    files: ReviewableFile[];
    exclusions: ReviewFileExclusion[];
    skippedSensitive: string[];
    skippedGenerated: string[];
    skippedUnsupported: SkippedReviewFile[];
};

/** The identity bound to a path before it is read, or why it could not be captured. */
export type ReviewFileIdentityCapture =
    | { kind: "captured"; identity: ReviewFileIdentity | undefined }
    | { kind: "failed"; message: string };

export type ReviewFileCollectionDependencies = {
    readFile: ReviewFileReader;
    isSensitivePath: (path: string) => boolean;
    isGeneratedPath: (path: string) => boolean;
    captureIdentity?: (path: string, cwd: string) => ReviewFileIdentityCapture;
};

export type ReviewFileReadResult =
    | {
          kind: "content";
          content: Buffer;
          identity?: ReviewFileIdentity;
      }
    | {
          kind: "unsupported";
          reason: ReviewFileUnsupportedReason;
      }
    | { kind: "read-error"; message: string };

export type ReviewFileReader = (
    path: string,
    cwd: string,
    expectedIdentity?: ReviewFileIdentity,
) => ReviewFileReadResult;
