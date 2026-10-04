import type { ReviewableFile } from "@/src/review/review-context.ts";
import type { ReviewFileReader } from "@/src/review/review-file-reader.ts";
import type { SkippedReviewFile } from "@/src/type/review.ts";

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

const looksBinary = (buffer: Buffer): boolean => buffer.includes(0);

export const collectReviewableFiles = (
    paths: readonly string[],
    cwd: string,
    dependencies: ReviewFileCollectionDependencies,
): ReviewableFiles => {
    const files: ReviewableFile[] = [];
    const skippedSensitive: string[] = [];
    const skippedGenerated: string[] = [];
    const skippedUnsupported: SkippedReviewFile[] = [];

    for (const path of paths) {
        if (dependencies.isSensitivePath(path)) {
            skippedSensitive.push(path);
            continue;
        }

        if (dependencies.isGeneratedPath(path)) {
            skippedGenerated.push(path);
            continue;
        }

        const result = dependencies.readFile(path, cwd);

        if (result.kind === "unsupported") {
            skippedUnsupported.push({ path, reason: result.reason });
            continue;
        }

        if (result.kind === "read-error") {
            skippedUnsupported.push({
                path,
                reason: "read-error",
                message: result.message,
            });
            continue;
        }

        if (looksBinary(result.content)) {
            skippedGenerated.push(path);
            continue;
        }

        files.push({ path, content: result.content });
    }

    return {
        files,
        skippedSensitive,
        skippedGenerated,
        skippedUnsupported,
    };
};
