import { createHash } from "node:crypto";

import {
    compareStrings,
    deepFreeze,
    hashJson,
} from "@/src/review/audit/value.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
    ReviewFileVersionIdentity,
} from "@/src/type/review/files.ts";
import type {
    ReviewInput,
    ReviewSnapshotExclusion,
    ReviewSourceSnapshot,
} from "@/src/type/review/source.ts";

export {
    captureAbsoluteFileVersion,
    capturePathIdentity,
    captureRootDirectoryIdentity,
    readWorkingTreeSnapshotFile,
} from "@/src/review/snapshot/filesystem.ts";

export const hashSnapshotValue = (value: string | Uint8Array) =>
    createHash("sha256").update(value).digest("hex");

export const freezeReviewInput = <T extends ReviewInput>(input: T) =>
    deepFreeze(input);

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

/** Whether both inputs carry the same unaltered, provider-neutral source snapshot. */
export const reviewSnapshotsMatch = (
    expected: ReviewInput,
    current: ReviewInput,
) => {
    const expectedSnapshot = expected.snapshot;
    const currentSnapshot = current.snapshot;
    return (
        expectedSnapshot !== undefined &&
        currentSnapshot !== undefined &&
        expectedSnapshot.inputHash === inputHash(expected) &&
        currentSnapshot.inputHash === inputHash(current) &&
        expectedSnapshot.hash === snapshotMetadataHash(expectedSnapshot) &&
        currentSnapshot.hash === snapshotMetadataHash(currentSnapshot) &&
        expectedSnapshot.hash === currentSnapshot.hash &&
        expectedSnapshot.inputHash === currentSnapshot.inputHash
    );
};

/** Rejects missing, altered, or different provider-neutral source snapshots. */
export const assertReviewSnapshotUnchanged = (
    expected: ReviewInput,
    current: ReviewInput,
) => {
    if (expected.snapshot === undefined || current.snapshot === undefined) {
        throw new Error("Review source snapshot metadata is required.");
    }
    if (!reviewSnapshotsMatch(expected, current)) {
        throw new Error("Review source snapshot changed or was altered.");
    }
};
