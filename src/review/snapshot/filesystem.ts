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

export const capturePathIdentity = (root: string, path: string) => {
    const absoluteRoot = resolve(root);
    const absolutePath = resolve(absoluteRoot, path);
    const relativePath = relative(absoluteRoot, absolutePath);
    if (
        relativePath.length === 0 ||
        relativePath === ".." ||
        relativePath.startsWith(`..${sep}`) ||
        isAbsolute(relativePath)
    ) {
        throw new Error("Source path is outside the repository root.");
    }

    const rootStats = lstatSync(absoluteRoot, { bigint: true });
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
        throw new Error("Repository root is not a regular directory.");
    }
    const ancestors: ReviewDirectoryIdentity[] = [
        directoryIdentity(".", rootStats),
    ];
    const components = relativePath.split(sep);
    let current = absoluteRoot;

    for (const [index, component] of components.entries()) {
        current = join(current, component);
        const stats = lstatSync(current, { bigint: true });
        const isLast = index === components.length - 1;
        if (!isLast) {
            if (stats.isSymbolicLink() || !stats.isDirectory()) {
                throw new UnsupportedPathAncestorError();
            }
            ancestors.push(
                directoryIdentity(
                    components.slice(0, index + 1).join("/"),
                    stats,
                ),
            );
            continue;
        }

        return {
            kind: "filesystem" as const,
            ...versionIdentity(stats),
            fileType: pathType(stats),
            ancestors,
        } satisfies ReviewFileSystemIdentity;
    }

    throw new Error("Source path is empty.");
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

/** Reads one regular worktree file through a no-follow descriptor and checks its identity. */
export const readWorkingTreeSnapshotFile = (
    path: string,
    cwd: string,
    expectedIdentity?: ReviewFileIdentity,
): ReviewFileReadResult => {
    let descriptor: number | undefined;
    try {
        const initial = capturePathIdentity(cwd, path);
        if (initial.fileType === "symbolic-link") {
            return { kind: "unsupported", reason: "symbolic-link" };
        }
        if (initial.fileType !== "file") {
            return { kind: "unsupported", reason: "not-regular-file" };
        }
        if (
            expectedIdentity !== undefined &&
            (!sameIdentity(expectedIdentity, initial) ||
                expectedIdentity.kind !== "filesystem")
        ) {
            return {
                kind: "read-error",
                message: "Source changed while being collected.",
            };
        }

        descriptor = openSync(
            resolve(cwd, path),
            constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        const opened = fstatSync(descriptor, { bigint: true });
        if (!sameVersion(initial, opened)) {
            return {
                kind: "read-error",
                message: "Source changed while being collected.",
            };
        }

        const content = readFileSync(descriptor);
        const afterRead = fstatSync(descriptor, { bigint: true });
        const finalIdentity = capturePathIdentity(cwd, path);
        if (
            !sameVersion(initial, afterRead) ||
            !sameIdentity(initial, finalIdentity)
        ) {
            return {
                kind: "read-error",
                message: "Source changed while being collected.",
            };
        }
        return { kind: "content", content, identity: initial };
    } catch (error) {
        if (errorCode(error) === "ELOOP") {
            return { kind: "unsupported", reason: "symbolic-link" };
        }
        return { kind: "read-error", message: errorMessage(error) };
    } finally {
        if (descriptor !== undefined) {
            closeSync(descriptor);
        }
    }
};
