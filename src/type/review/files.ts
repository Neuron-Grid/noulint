import type {
    ReviewFileUnsupportedReason,
    SkippedReviewFile,
} from "@/src/type/review/source.ts";

export type SourceContextLimits = {
    maxFileBytes: number;
    maxTotalBytes: number;
};

export type ReviewableFile = {
    path: string;
    content: Buffer;
};

export type ReviewableFiles = {
    files: ReviewableFile[];
    skippedSensitive: string[];
    skippedGenerated: string[];
    skippedUnsupported: SkippedReviewFile[];
};

export type ReviewFileCollectionDependencies = {
    readFile: ReviewFileReader;
    isSensitivePath: (path: string) => boolean;
    isGeneratedPath: (path: string) => boolean;
};

export type ReviewFileReadResult =
    | { kind: "content"; content: Buffer }
    | {
          kind: "unsupported";
          reason: ReviewFileUnsupportedReason;
      }
    | { kind: "read-error"; message: string };

export type ReviewFileReader = (
    path: string,
    cwd: string,
) => ReviewFileReadResult;
