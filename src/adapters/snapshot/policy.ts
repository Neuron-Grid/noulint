import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
    ReviewFileReader,
    ReviewFileReadResult,
    SnapshotFileStats,
    SnapshotFileSystem,
} from "@/src/adapters/files/model.ts";
import { canonicalJson } from "@/src/audit/coverage/value.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    ReviewFileSystemIdentity,
    ReviewFileVersionIdentity,
} from "@/src/audit/source-identity.ts";

const versionIdentity = (
    stats: Pick<SnapshotFileStats, keyof ReviewFileVersionIdentity>,
): ReviewFileVersionIdentity => ({
    dev: stats.dev.toString(),
    ino: stats.ino.toString(),
    mode: stats.mode.toString(8),
    size: stats.size.toString(),
    mtimeNs: stats.mtimeNs.toString(),
    ctimeNs: stats.ctimeNs.toString(),
});

const directoryIdentity = (
    path: string,
    stats: Pick<
        SnapshotFileStats,
        "dev" | "ino" | "mode" | "mtimeNs" | "ctimeNs"
    >,
): ReviewDirectoryIdentity => ({
    path,
    dev: stats.dev.toString(),
    ino: stats.ino.toString(),
    mode: stats.mode.toString(8),
    mtimeNs: stats.mtimeNs.toString(),
    ctimeNs: stats.ctimeNs.toString(),
});

const pathType = (
    stats: Pick<SnapshotFileStats, "isFile" | "isSymbolicLink" | "isDirectory">,
) => {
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

const absoluteSnapshotRoot = (
    fileSystem: Pick<SnapshotFileSystem, "resolveRoot">,
    root: string,
) => {
    const absoluteRoot = fileSystem.resolveRoot(root);
    if (!isAbsolute(absoluteRoot))
        throw new Error("Snapshot root must resolve to an absolute path.");
    return absoluteRoot;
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
    fileSystem: Pick<SnapshotFileSystem, "lstat">,
    absoluteRoot: string,
    components: readonly string[],
) =>
    components.slice(0, -1).map((_component, index) => {
        const prefix = components.slice(0, index + 1);
        const stats = fileSystem.lstat(join(absoluteRoot, ...prefix));
        if (stats.isSymbolicLink() || !stats.isDirectory()) {
            throw new UnsupportedPathAncestorError();
        }
        return directoryIdentity(prefix.join("/"), stats);
    });

const capturePathIdentityWith = (
    fileSystem: Pick<SnapshotFileSystem, "lstat">,
    absoluteRoot: string,
    path: string,
) => {
    const components = sourcePathComponents(absoluteRoot, path);
    const rootStats = fileSystem.lstat(absoluteRoot);
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
        throw new Error("Repository root is not a regular directory.");
    }
    const ancestors = [
        directoryIdentity(".", rootStats),
        ...ancestorIdentities(fileSystem, absoluteRoot, components),
    ];
    const stats = fileSystem.lstat(join(absoluteRoot, ...components));
    return {
        kind: "filesystem" as const,
        ...versionIdentity(stats),
        fileType: pathType(stats),
        ancestors,
    } satisfies ReviewFileSystemIdentity;
};

/** Creates identity capture operations over explicit filesystem capabilities. */
export const createSnapshotIdentityCapture = (
    fileSystem: Pick<SnapshotFileSystem, "resolveRoot" | "lstat">,
) => {
    const capabilities = Object.freeze({ ...fileSystem });

    const captureAbsoluteFileVersion = (path: string) => {
        const stats = capabilities.lstat(path);
        if (stats.isSymbolicLink() || !stats.isFile()) {
            throw new Error("Git index is not a regular file.");
        }
        return versionIdentity(stats);
    };

    const captureRootDirectoryIdentity = (root: string) => {
        const absoluteRoot = absoluteSnapshotRoot(capabilities, root);
        const stats = capabilities.lstat(absoluteRoot);
        if (stats.isSymbolicLink() || !stats.isDirectory()) {
            throw new Error("Repository root is not a regular directory.");
        }
        return directoryIdentity(".", stats);
    };

    const capturePathIdentity = (root: string, path: string) =>
        capturePathIdentityWith(
            capabilities,
            absoluteSnapshotRoot(capabilities, root),
            path,
        );

    return Object.freeze({
        captureAbsoluteFileVersion,
        captureRootDirectoryIdentity,
        capturePathIdentity,
    });
};

const sameVersion = (
    identity: ReviewFileSystemIdentity,
    stats: SnapshotFileStats,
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

const SOURCE_CHANGED: ReviewFileReadResult = Object.freeze({
    kind: "read-error",
    message: "Source changed while being collected.",
});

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
    fileSystem: SnapshotFileSystem,
    path: string,
    use: (descriptor: number) => T,
) => {
    const descriptor = fileSystem.openNoFollow(path);
    try {
        return use(descriptor);
    } finally {
        fileSystem.close(descriptor);
    }
};

/** Reads the content only if the file keeps its captured version before, during, and after the read. */
const readStableContent = (
    fileSystem: SnapshotFileSystem,
    path: string,
    absoluteRoot: string,
    initial: ReviewFileSystemIdentity,
) =>
    withNoFollowDescriptor(
        fileSystem,
        resolve(absoluteRoot, path),
        (descriptor) => {
            if (!sameVersion(initial, fileSystem.fstat(descriptor)))
                return SOURCE_CHANGED;
            const content = fileSystem.read(descriptor);
            const unchanged =
                sameVersion(initial, fileSystem.fstat(descriptor)) &&
                sameIdentity(
                    initial,
                    capturePathIdentityWith(fileSystem, absoluteRoot, path),
                );
            return unchanged
                ? ({ kind: "content", content, identity: initial } as const)
                : SOURCE_CHANGED;
        },
    );

const readCapturedFile = (
    fileSystem: SnapshotFileSystem,
    path: string,
    absoluteRoot: string,
    expectedIdentity: ReviewFileIdentity | undefined,
): ReviewFileReadResult => {
    const initial = capturePathIdentityWith(fileSystem, absoluteRoot, path);
    const unsupported = unsupportedFileType(initial);
    if (unsupported !== undefined) return unsupported;
    if (
        expectedIdentity !== undefined &&
        (!sameIdentity(expectedIdentity, initial) ||
            expectedIdentity.kind !== "filesystem")
    ) {
        return SOURCE_CHANGED;
    }
    return readStableContent(fileSystem, path, absoluteRoot, initial);
};

/** Creates an internal snapshot reader with explicit synchronous filesystem capabilities. */
export const createWorkingTreeSnapshotFileReader = (
    fileSystem: SnapshotFileSystem,
) => {
    const capabilities = Object.freeze({ ...fileSystem });
    const read: ReviewFileReader = (path, cwd, expectedIdentity) => {
        try {
            const absoluteRoot = absoluteSnapshotRoot(capabilities, cwd);
            return readCapturedFile(
                capabilities,
                path,
                absoluteRoot,
                expectedIdentity,
            );
        } catch (error) {
            return errorCode(error) === "ELOOP"
                ? { kind: "unsupported", reason: "symbolic-link" }
                : { kind: "read-error", message: errorMessage(error) };
        }
    };
    return read;
};
