import { hashSnapshotValue } from "@/src/review/snapshot.ts";
import type {
    ReviewableFile,
    ReviewableFiles,
    ReviewFileCollectionDependencies,
    ReviewFileExclusion,
    ReviewFileIdentity,
} from "@/src/type/review/files.ts";
import type { SkippedReviewFile } from "@/src/type/review/source.ts";

export type {
    ReviewableFiles,
    ReviewFileCollectionDependencies,
} from "@/src/type/review/files.ts";

const looksBinary = (buffer: Buffer) => buffer.includes(0);

const unsupportedIdentity = (identity: ReviewFileIdentity) => {
    if (identity.kind === "filesystem") {
        if (identity.fileType === "symbolic-link")
            return "symbolic-link" as const;
        if (identity.fileType !== "file") return "not-regular-file" as const;
        return undefined;
    }
    if (identity.mode === "120000") return "symbolic-link" as const;
    if (
        identity.stage !== 0 ||
        (identity.mode !== "100644" && identity.mode !== "100755")
    ) {
        return "not-regular-file" as const;
    }
    return undefined;
};

const readErrorMessage = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

export const collectReviewableFiles = (
    paths: readonly string[],
    cwd: string,
    dependencies: ReviewFileCollectionDependencies,
) => {
    const files: ReviewableFile[] = [];
    const exclusions: ReviewFileExclusion[] = [];
    const skippedSensitive: string[] = [];
    const skippedGenerated: string[] = [];
    const skippedUnsupported: SkippedReviewFile[] = [];

    for (const path of paths) {
        let identity: ReviewFileIdentity | undefined;
        let identityError: unknown;
        try {
            identity = dependencies.captureIdentity?.(path, cwd);
        } catch (error) {
            identityError = error;
        }

        const unsupportedReason =
            identity === undefined ? undefined : unsupportedIdentity(identity);
        if (unsupportedReason !== undefined) {
            skippedUnsupported.push({ path, reason: unsupportedReason });
            exclusions.push({
                path,
                reason: "unsupported",
                detail: unsupportedReason,
                ...(identity === undefined ? {} : { identity }),
            });
            continue;
        }

        if (dependencies.isSensitivePath(path)) {
            skippedSensitive.push(path);
            exclusions.push({
                path,
                reason: "sensitive",
                ...(identity ? { identity } : {}),
            });
            continue;
        }

        if (dependencies.isGeneratedPath(path)) {
            skippedGenerated.push(path);
            exclusions.push({
                path,
                reason: "generated",
                ...(identity ? { identity } : {}),
            });
            continue;
        }

        if (identityError !== undefined) {
            const message = readErrorMessage(identityError);
            skippedUnsupported.push({ path, reason: "read-error", message });
            exclusions.push({ path, reason: "read-error", detail: message });
            continue;
        }

        const result = dependencies.readFile(path, cwd, identity);
        if (result.kind === "unsupported") {
            skippedUnsupported.push({ path, reason: result.reason });
            exclusions.push({
                path,
                reason: "unsupported",
                detail: result.reason,
                ...(identity ? { identity } : {}),
            });
            continue;
        }

        if (result.kind === "read-error") {
            skippedUnsupported.push({
                path,
                reason: "read-error",
                message: result.message,
            });
            exclusions.push({
                path,
                reason: "read-error",
                detail: result.message,
                ...(identity ? { identity } : {}),
            });
            continue;
        }

        const readIdentity = result.identity ?? identity;
        if (looksBinary(result.content)) {
            skippedGenerated.push(path);
            exclusions.push({
                path,
                reason: "binary",
                contentHash: hashSnapshotValue(result.content),
                ...(readIdentity ? { identity: readIdentity } : {}),
            });
            continue;
        }

        files.push({
            path,
            content: result.content,
            ...(readIdentity ? { identity: readIdentity } : {}),
        });
    }

    return {
        files,
        exclusions,
        skippedSensitive,
        skippedGenerated,
        skippedUnsupported,
    } satisfies ReviewableFiles;
};
