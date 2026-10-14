import type {
    ReviewFileUnsupportedReason,
    SkippedReviewFile,
} from "@/src/type/review/source.ts";

export type SourceContextLimits = {
    maxFileBytes: number;
    maxTotalBytes: number;
};

export type ReviewDirectoryIdentity = {
    path: string;
    dev: string;
    ino: string;
    mode: string;
    mtimeNs: string;
    ctimeNs: string;
};

export type ReviewFileVersionIdentity = {
    dev: string;
    ino: string;
    mode: string;
    size: string;
    mtimeNs: string;
    ctimeNs: string;
};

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

export type ReviewFileSystemIdentity = ReviewFileVersionIdentity & {
    kind: "filesystem";
    fileType: "file" | "symbolic-link" | "directory" | "other";
    ancestors: readonly ReviewDirectoryIdentity[];
};

export type ReviewGitFileIdentity = {
    kind: "git";
    mode: string;
    objectId: string;
    stage: number;
};

export type ReviewFileIdentity =
    | ReviewFileSystemIdentity
    | ReviewGitFileIdentity;

export type ReviewFileExclusion = {
    path: string;
    reason: "sensitive" | "generated" | "binary" | "unsupported" | "read-error";
    detail?: string;
    identity?: ReviewFileIdentity;
    contentHash?: string;
};

export type ReviewableFile = {
    path: string;
    content: Buffer;
    identity?: ReviewFileIdentity;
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
