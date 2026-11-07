import type {
    ReviewableFiles,
    ReviewFileCollectionDependencies,
    ReviewFileExclusion,
    ReviewFileReadResult,
} from "@/src/adapters/files/model.ts";
import type {
    ReviewFileUnsupportedReason,
    SkippedReviewFile,
} from "@/src/audit/input.ts";
import { hashSnapshotValue } from "@/src/audit/snapshot.ts";
import type { ReviewableFile } from "@/src/audit/source-content.ts";
import type { ReviewFileIdentity } from "@/src/audit/source-identity.ts";

export type {
    ReviewableFiles,
    ReviewFileCollectionDependencies,
} from "@/src/adapters/files/model.ts";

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

/** A path either excluded before reading, or readable with its pre-read identity. */
type PreReadDecision =
    | { kind: "excluded"; collected: CollectedPath }
    | { kind: "readable"; identity: ReviewFileIdentity | undefined };

/**
 * Applies the pre-read rules: unsupported identities, sensitive paths, and
 * generated paths are excluded; an identity that could not be captured is a
 * read error.
 */
const decideBeforeRead = (
    path: string,
    cwd: string,
    dependencies: ReviewFileCollectionDependencies,
): PreReadDecision => {
    const capture = dependencies.captureIdentity?.(path, cwd) ?? {
        kind: "captured",
        identity: undefined,
    };
    const identity = capture.kind === "captured" ? capture.identity : undefined;
    const unsupportedReason =
        identity === undefined ? undefined : unsupportedIdentity(identity);
    const excluded = (collected: CollectedPath): PreReadDecision => ({
        kind: "excluded",
        collected,
    });
    if (unsupportedReason !== undefined)
        return excluded(unsupported(path, unsupportedReason, identity));
    if (dependencies.isSensitivePath(path))
        return excluded({
            kind: "sensitive",
            exclusion: { path, reason: "sensitive", ...withIdentity(identity) },
        });
    if (dependencies.isGeneratedPath(path))
        return excluded({
            kind: "generated",
            exclusion: { path, reason: "generated", ...withIdentity(identity) },
        });
    if (capture.kind === "failed")
        return excluded({
            kind: "unsupported",
            skipped: { path, reason: "read-error", message: capture.message },
            exclusion: { path, reason: "read-error", detail: capture.message },
        });
    return { kind: "readable", identity };
};

/** Classifies a read result; content containing NUL bytes is excluded as binary. */
const collectedFromRead = (
    path: string,
    result: ReviewFileReadResult,
    identity: ReviewFileIdentity | undefined,
): CollectedPath => {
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

/** Collects one path: the pre-read rules first, then the read result. */
const collectPath = (
    path: string,
    cwd: string,
    dependencies: ReviewFileCollectionDependencies,
): CollectedPath => {
    const decision = decideBeforeRead(path, cwd, dependencies);
    return decision.kind === "excluded"
        ? decision.collected
        : collectedFromRead(
              path,
              dependencies.readFile(path, cwd, decision.identity),
              decision.identity,
          );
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
