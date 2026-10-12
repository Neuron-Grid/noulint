import { hashSnapshotValue } from "@/src/review/snapshot.ts";
import type {
    ReviewableFile,
    ReviewableFiles,
    ReviewFileCollectionDependencies,
    ReviewFileExclusion,
    ReviewFileIdentity,
} from "@/src/type/review/files.ts";
import type {
    ReviewFileUnsupportedReason,
    SkippedReviewFile,
} from "@/src/type/review/source.ts";

export type {
    ReviewableFiles,
    ReviewFileCollectionDependencies,
} from "@/src/type/review/files.ts";

/** How one path is collected: as content, or as an exclusion recorded in a skip list. */
type CollectedPath =
    | { kind: "file"; file: ReviewableFile }
    | { kind: "sensitive"; exclusion: ReviewFileExclusion }
    | { kind: "generated"; exclusion: ReviewFileExclusion }
    | {
          kind: "unsupported";
          exclusion: ReviewFileExclusion;
          skipped: SkippedReviewFile;
      };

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

const withIdentity = (identity: ReviewFileIdentity | undefined) =>
    identity === undefined ? {} : { identity };

const unsupported = (
    path: string,
    reason: ReviewFileUnsupportedReason,
    identity: ReviewFileIdentity | undefined,
): CollectedPath => ({
    kind: "unsupported",
    skipped: { path, reason },
    exclusion: {
        path,
        reason: "unsupported",
        detail: reason,
        ...withIdentity(identity),
    },
});

const readError = (
    path: string,
    message: string,
    identity: ReviewFileIdentity | undefined,
): CollectedPath => ({
    kind: "unsupported",
    skipped: { path, reason: "read-error", message },
    exclusion: {
        path,
        reason: "read-error",
        detail: message,
        ...withIdentity(identity),
    },
});

/**
 * Collects one path. Unsupported identities, sensitive paths, and generated
 * paths are excluded before reading; an identity that could not be captured is
 * a read error; read content containing NUL bytes is excluded as binary.
 */
const collectPath = (
    path: string,
    cwd: string,
    dependencies: ReviewFileCollectionDependencies,
): CollectedPath => {
    const capture = dependencies.captureIdentity?.(path, cwd) ?? {
        kind: "captured",
        identity: undefined,
    };
    const identity = capture.kind === "captured" ? capture.identity : undefined;
    const unsupportedReason =
        identity === undefined ? undefined : unsupportedIdentity(identity);
    if (unsupportedReason !== undefined)
        return unsupported(path, unsupportedReason, identity);
    if (dependencies.isSensitivePath(path))
        return {
            kind: "sensitive",
            exclusion: { path, reason: "sensitive", ...withIdentity(identity) },
        };
    if (dependencies.isGeneratedPath(path))
        return {
            kind: "generated",
            exclusion: { path, reason: "generated", ...withIdentity(identity) },
        };
    if (capture.kind === "failed")
        return {
            kind: "unsupported",
            skipped: { path, reason: "read-error", message: capture.message },
            exclusion: { path, reason: "read-error", detail: capture.message },
        };

    const result = dependencies.readFile(path, cwd, identity);
    if (result.kind === "unsupported")
        return unsupported(path, result.reason, identity);
    if (result.kind === "read-error")
        return readError(path, result.message, identity);
    const readIdentity = result.identity ?? identity;
    if (looksBinary(result.content))
        return {
            kind: "generated",
            exclusion: {
                path,
                reason: "binary",
                contentHash: hashSnapshotValue(result.content),
                ...withIdentity(readIdentity),
            },
        };
    return {
        kind: "file",
        file: { path, content: result.content, ...withIdentity(readIdentity) },
    };
};

/** Collects each path in order and groups the files, exclusions, and skip lists. */
export const collectReviewableFiles = (
    paths: readonly string[],
    cwd: string,
    dependencies: ReviewFileCollectionDependencies,
) => {
    const collected = paths.map((path) => collectPath(path, cwd, dependencies));
    return {
        files: collected.flatMap((item) =>
            item.kind === "file" ? [item.file] : [],
        ),
        exclusions: collected.flatMap((item) =>
            item.kind === "file" ? [] : [item.exclusion],
        ),
        skippedSensitive: collected.flatMap((item) =>
            item.kind === "sensitive" ? [item.exclusion.path] : [],
        ),
        skippedGenerated: collected.flatMap((item) =>
            item.kind === "generated" ? [item.exclusion.path] : [],
        ),
        skippedUnsupported: collected.flatMap((item) =>
            item.kind === "unsupported" ? [item.skipped] : [],
        ),
    } satisfies ReviewableFiles;
};
