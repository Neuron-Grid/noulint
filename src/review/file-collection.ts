import type {
    ReviewableFile,
    ReviewableFiles,
    ReviewFileCollectionDependencies,
} from "@/src/type/review/files.ts";
import type { SkippedReviewFile } from "@/src/type/review/source.ts";

export type {
    ReviewableFiles,
    ReviewFileCollectionDependencies,
} from "@/src/type/review/files.ts";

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
