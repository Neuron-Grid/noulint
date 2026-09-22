import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ReviewableFile } from "./review-context.ts";
import { isGeneratedPath, isSensitivePath } from "./review-path-policy.ts";

export type ReviewFileReadResult =
    | { kind: "content"; content: Buffer }
    | { kind: "unsupported"; reason: "not-regular-file" | "symbolic-link" };

export type ReviewFileReader = (
    path: string,
    cwd: string,
) => ReviewFileReadResult;

export type ReviewableFiles = {
    files: ReviewableFile[];
    skippedSensitive: string[];
    skippedGenerated: string[];
};

const looksBinary = (buffer: Buffer): boolean => buffer.includes(0);

export const readWorkingTreeFile: ReviewFileReader = (path, cwd) => {
    const absolutePath = resolve(cwd, path);
    const stats = lstatSync(absolutePath);

    if (stats.isSymbolicLink()) {
        return { kind: "unsupported", reason: "symbolic-link" };
    }

    if (!stats.isFile()) {
        return { kind: "unsupported", reason: "not-regular-file" };
    }

    return { kind: "content", content: readFileSync(absolutePath) };
};

export const collectReviewableFiles = (
    paths: readonly string[],
    cwd: string,
    readFile: ReviewFileReader,
): ReviewableFiles => {
    const files: ReviewableFile[] = [];
    const skippedSensitive: string[] = [];
    const skippedGenerated: string[] = [];

    for (const path of paths) {
        if (isSensitivePath(path)) {
            skippedSensitive.push(path);
            continue;
        }

        if (isGeneratedPath(path)) {
            skippedGenerated.push(path);
            continue;
        }

        const result = readFile(path, cwd);

        if (result.kind === "unsupported" || looksBinary(result.content)) {
            skippedGenerated.push(path);
            continue;
        }

        files.push({ path, content: result.content });
    }

    return { files, skippedSensitive, skippedGenerated };
};
