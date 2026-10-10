import { createHash } from "node:crypto";
import {
    closeSync,
    constants,
    fstatSync,
    lstatSync,
    openSync,
    readFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    ReviewFileReadResult,
    ReviewFileSystemIdentity,
    ReviewFileVersionIdentity,
} from "@/src/type/review/files.ts";
import type {
    ReviewInput,
    ReviewSnapshotExclusion,
    ReviewSourceSnapshot,
} from "@/src/type/review/source.ts";

const compareStrings = (left: string, right: string) =>
    left < right ? -1 : left > right ? 1 : 0;

const canonicalJson = (value: unknown): string => {
    if (value === null || typeof value !== "object") {
        const serialized = JSON.stringify(value);
        return serialized === undefined ? "null" : serialized;
    }
    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(",")}]`;
    }
    return `{${Object.entries(value)
        .sort(([left], [right]) => compareStrings(left, right))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
        .join(",")}}`;
};

export const hashSnapshotValue = (value: string | Uint8Array) =>
    createHash("sha256").update(value).digest("hex");

const hashJson = (value: unknown) => hashSnapshotValue(canonicalJson(value));

const deepFreeze = <T>(value: T) => {
    if (
        value !== null &&
        typeof value === "object" &&
        !Object.isFrozen(value)
    ) {
        Object.freeze(value);
        for (const child of Object.values(value)) {
            deepFreeze(child);
        }
    }
    return value;
};

export const freezeReviewInput = <T extends ReviewInput>(input: T) =>
    deepFreeze(input);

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
                throw new Error("Source path has an unsupported ancestor.");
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

const inputHash = (input: ReviewInput) => {
    const { snapshot: _snapshot, ...sourceInput } = input;
    return hashJson(sourceInput);
};

const snapshotMetadataHash = (snapshot: ReviewSourceSnapshot) => {
    const { hash: _hash, inputHash: _inputHash, ...metadata } = snapshot;
    return hashJson(metadata);
};

/** Builds immutable, provider-neutral source and exclusion evidence for one collected input. */
export const createReviewSourceSnapshot = (
    input: ReviewInput,
    metadata: {
        expectedSources: readonly string[];
        files: readonly {
            path: string;
            contentHash: string;
            identity?: ReviewFileIdentity;
        }[];
        exclusions: readonly ReviewSnapshotExclusion[];
        directories: readonly ReviewDirectoryIdentity[];
        indexTreeHash?: string;
        indexFileIdentity?: ReviewFileVersionIdentity;
    },
) => {
    const expectedSources = [...metadata.expectedSources].toSorted(
        compareStrings,
    );
    if (new Set(expectedSources).size !== expectedSources.length) {
        throw new Error("Source snapshot contains duplicate expected paths.");
    }
    const files = metadata.files
        .map((file) => {
            if (file.identity === undefined) {
                throw new Error(
                    "Source snapshot is missing a file read identity.",
                );
            }
            return { ...file, identity: file.identity };
        })
        .toSorted((left, right) => compareStrings(left.path, right.path));
    const exclusions = [...metadata.exclusions].toSorted(
        (left, right) =>
            compareStrings(left.path, right.path) ||
            compareStrings(left.reason, right.reason),
    );
    const classifications = new Map<string, number>();
    for (const item of [...files, ...exclusions]) {
        classifications.set(
            item.path,
            (classifications.get(item.path) ?? 0) + 1,
        );
    }
    if (
        expectedSources.some((path) => classifications.get(path) !== 1) ||
        [...classifications.keys()].some(
            (path) => !expectedSources.includes(path),
        )
    ) {
        throw new Error(
            "Source snapshot has an unclassified or duplicate expected path.",
        );
    }

    const directories = [
        ...new Map(
            metadata.directories.map((item) => [item.path, item]),
        ).values(),
    ].toSorted((left, right) => compareStrings(left.path, right.path));
    const body = {
        version: 1 as const,
        source: input.source,
        expectedSources,
        files,
        exclusions,
        directories,
        diffHash: hashSnapshotValue(input.diff),
        ...(metadata.indexTreeHash === undefined
            ? {}
            : { indexTreeHash: metadata.indexTreeHash }),
        ...(metadata.indexFileIdentity === undefined
            ? {}
            : { indexFileIdentity: metadata.indexFileIdentity }),
    };
    return deepFreeze({
        ...body,
        inputHash: inputHash(input),
        hash: hashJson(body),
    });
};

/** Rejects missing, altered, or different provider-neutral source snapshots. */
export const assertReviewSnapshotUnchanged = (
    expected: ReviewInput,
    current: ReviewInput,
) => {
    const expectedSnapshot = expected.snapshot;
    const currentSnapshot = current.snapshot;
    if (expectedSnapshot === undefined || currentSnapshot === undefined) {
        throw new Error("Review source snapshot metadata is required.");
    }
    const expectedMatchesInput =
        expectedSnapshot.inputHash === inputHash(expected);
    const currentMatchesInput =
        currentSnapshot.inputHash === inputHash(current);
    const expectedMetadataIsValid =
        expectedSnapshot.hash === snapshotMetadataHash(expectedSnapshot);
    const currentMetadataIsValid =
        currentSnapshot.hash === snapshotMetadataHash(currentSnapshot);
    if (
        !expectedMatchesInput ||
        !currentMatchesInput ||
        !expectedMetadataIsValid ||
        !currentMetadataIsValid ||
        expectedSnapshot.hash !== currentSnapshot.hash ||
        expectedSnapshot.inputHash !== currentSnapshot.inputHash
    ) {
        throw new Error("Review source snapshot changed or was altered.");
    }
};
