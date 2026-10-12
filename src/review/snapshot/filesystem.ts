import {
    closeSync,
    constants,
    fstatSync,
    lstatSync,
    openSync,
    readFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { canonicalJson } from "@/src/review/audit/value.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    ReviewFileReadResult,
    ReviewFileSystemIdentity,
    ReviewFileVersionIdentity,
} from "@/src/type/review/files.ts";

const versionIdentity = (stats: {
    dev: bigint;
    ino: bigint;
    mode: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
}): ReviewFileVersionIdentity => ({
    dev: stats.dev.toString(),
    ino: stats.ino.toString(),
    mode: stats.mode.toString(8),
    size: stats.size.toString(),
    mtimeNs: stats.mtimeNs.toString(),
    ctimeNs: stats.ctimeNs.toString(),
});

const directoryIdentity = (
    path: string,
    stats: {
        dev: bigint;
        ino: bigint;
        mode: bigint;
        mtimeNs: bigint;
        ctimeNs: bigint;
    },
): ReviewDirectoryIdentity => ({
    path,
    dev: stats.dev.toString(),
    ino: stats.ino.toString(),
    mode: stats.mode.toString(8),
    mtimeNs: stats.mtimeNs.toString(),
    ctimeNs: stats.ctimeNs.toString(),
});

const pathType = (stats: {
    isFile: () => boolean;
    isSymbolicLink: () => boolean;
    isDirectory: () => boolean;
}) => {
    if (stats.isSymbolicLink()) return "symbolic-link" as const;
    if (stats.isFile()) return "file" as const;
    if (stats.isDirectory()) return "directory" as const;
    return "other" as const;
};

/** A source path crosses a symbolic link or non-directory ancestor; it is never followed. */
export class UnsupportedPathAncestorError extends Error {
    constructor() {
        super("Source path has an unsupported ancestor.");
        this.name = "UnsupportedPathAncestorError";
    }
}

/** Captures bigint lstat identity without opening or reading the target. */
export const captureAbsoluteFileVersion = (path: string) => {
    const stats = lstatSync(path, { bigint: true });
    if (stats.isSymbolicLink() || !stats.isFile()) {
        throw new Error("Git index is not a regular file.");
    }
    return versionIdentity(stats);
};

export const captureRootDirectoryIdentity = (root: string) => {
    const stats = lstatSync(resolve(root), { bigint: true });
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new Error("Repository root is not a regular directory.");
    }
    return directoryIdentity(".", stats);
};

/** The repository-relative path components, rejecting the root itself and escapes. */
const sourcePathComponents = (absoluteRoot: string, path: string) => {
    const relativePath = relative(absoluteRoot, resolve(absoluteRoot, path));
    if (
        relativePath.length === 0 ||
        relativePath === ".." ||
        relativePath.startsWith(`..${sep}`) ||
        isAbsolute(relativePath)
    ) {
        throw new Error("Source path is outside the repository root.");
    }
    return relativePath.split(sep);
};

/** Identities of each directory above the source, rejecting any non-directory or link. */
const ancestorIdentities = (
    absoluteRoot: string,
    components: readonly string[],
) =>
    components.slice(0, -1).map((_component, index) => {
        const prefix = components.slice(0, index + 1);
        const stats = lstatSync(join(absoluteRoot, ...prefix), {
            bigint: true,
        });
        if (stats.isSymbolicLink() || !stats.isDirectory()) {
            throw new UnsupportedPathAncestorError();
        }
        return directoryIdentity(prefix.join("/"), stats);
    });

export const capturePathIdentity = (root: string, path: string) => {
    const absoluteRoot = resolve(root);
    const components = sourcePathComponents(absoluteRoot, path);
    const rootStats = lstatSync(absoluteRoot, { bigint: true });
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
        throw new Error("Repository root is not a regular directory.");
    }
    const ancestors = [
        directoryIdentity(".", rootStats),
        ...ancestorIdentities(absoluteRoot, components),
    ];
    const stats = lstatSync(join(absoluteRoot, ...components), {
        bigint: true,
    });
    return {
        kind: "filesystem" as const,
        ...versionIdentity(stats),
        fileType: pathType(stats),
        ancestors,
    } satisfies ReviewFileSystemIdentity;
};

const sameVersion = (
    identity: ReviewFileSystemIdentity,
    stats: Parameters<typeof versionIdentity>[0] & {
        isFile: () => boolean;
        isSymbolicLink: () => boolean;
        isDirectory: () => boolean;
    },
) =>
    canonicalJson(identity) ===
    canonicalJson({
        kind: "filesystem",
        ...versionIdentity(stats),
        fileType: pathType(stats),
        ancestors: identity.ancestors,
    });

const sameIdentity = (left: ReviewFileIdentity, right: ReviewFileIdentity) =>
    canonicalJson(left) === canonicalJson(right);

const errorCode = (error: unknown) =>
    error instanceof Error && "code" in error ? error.code : undefined;

const errorMessage = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

const SOURCE_CHANGED: ReviewFileReadResult = {
    kind: "read-error",
    message: "Source changed while being collected.",
};

const unsupportedFileType = (
    identity: ReviewFileSystemIdentity,
): ReviewFileReadResult | undefined => {
    if (identity.fileType === "symbolic-link")
        return { kind: "unsupported", reason: "symbolic-link" };
    if (identity.fileType !== "file")
        return { kind: "unsupported", reason: "not-regular-file" };
    return undefined;
};

/** Opens a path without following a final link, and always closes the descriptor. */
const withNoFollowDescriptor = <T>(
    path: string,
    use: (descriptor: number) => T,
) => {
    const descriptor = openSync(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
        return use(descriptor);
    } finally {
        closeSync(descriptor);
    }
};

/** Reads the content only if the file keeps its captured version before, during, and after the read. */
const readStableContent = (
    path: string,
    cwd: string,
    initial: ReviewFileSystemIdentity,
) =>
    withNoFollowDescriptor(resolve(cwd, path), (descriptor) => {
        if (!sameVersion(initial, fstatSync(descriptor, { bigint: true })))
            return SOURCE_CHANGED;
        const content = readFileSync(descriptor);
        const unchanged =
            sameVersion(initial, fstatSync(descriptor, { bigint: true })) &&
            sameIdentity(initial, capturePathIdentity(cwd, path));
        return unchanged
            ? ({ kind: "content", content, identity: initial } as const)
            : SOURCE_CHANGED;
    });

const readCapturedFile = (
    path: string,
    cwd: string,
    expectedIdentity: ReviewFileIdentity | undefined,
): ReviewFileReadResult => {
    const initial = capturePathIdentity(cwd, path);
    const unsupported = unsupportedFileType(initial);
    if (unsupported !== undefined) return unsupported;
    if (
        expectedIdentity !== undefined &&
        (!sameIdentity(expectedIdentity, initial) ||
            expectedIdentity.kind !== "filesystem")
    ) {
        return SOURCE_CHANGED;
    }
    return readStableContent(path, cwd, initial);
};

/** Reads one regular worktree file through a no-follow descriptor and checks its identity. */
export const readWorkingTreeSnapshotFile = (
    path: string,
    cwd: string,
    expectedIdentity?: ReviewFileIdentity,
): ReviewFileReadResult => {
    try {
        return readCapturedFile(path, cwd, expectedIdentity);
    } catch (error) {
        return errorCode(error) === "ELOOP"
            ? { kind: "unsupported", reason: "symbolic-link" }
            : { kind: "read-error", message: errorMessage(error) };
    }
};
