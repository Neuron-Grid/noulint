import { compareStrings, hash, hashJson } from "@/src/audit/coverage/value.ts";
import type {
    ReviewInput,
    ReviewSnapshotExclusion,
} from "@/src/audit/input.ts";
import { sameStringSet, sortedUnique } from "@/src/audit/mece/identifiers.ts";
import { assertReviewSnapshotUnchanged } from "@/src/audit/snapshot.ts";

export type SourceManifest = {
    source: ReviewInput["source"];
    snapshot: ReviewInput["snapshot"] | null;
    snapshotHash: string;
    changedPaths: readonly string[];
    expectedSources: readonly string[];
    actualSources: readonly {
        id: string;
        path: string;
        byteLength: number;
        contentHash: string;
        truncated: boolean;
    }[];
    exclusions: readonly {
        path: string;
        reason: ReviewSnapshotExclusion["reason"];
    }[];
    diff: { byteLength: number; contentHash: string } | null;
    hash: string;
};

const exclusionsFor = (input: ReviewInput) => {
    const snapshotReasons = new Map(
        input.snapshot?.exclusions.map(({ path, reason }) => [path, reason]) ??
            [],
    );
    const exclusions: Array<{
        path: string;
        reason: ReviewSnapshotExclusion["reason"];
    }> = [
        ...(input.snapshot?.exclusions.map(({ path, reason }) => ({
            path,
            reason,
        })) ?? []),
        ...(input.configuredExclusions ?? []).map(({ path, reason }) => ({
            path,
            reason,
        })),
        ...input.skippedSensitive.map((path) => ({
            path,
            reason: "sensitive" as const,
        })),
        ...input.skippedGenerated.map((path) => ({
            path,
            reason:
                snapshotReasons.get(path) === "binary"
                    ? ("binary" as const)
                    : ("generated" as const),
        })),
        ...input.skippedUnsupported.map(({ path, reason }) => ({
            path,
            reason:
                reason === "read-error"
                    ? ("read-error" as const)
                    : ("unsupported" as const),
        })),
    ];
    const unique = new Map(
        exclusions.map((entry) => [`${entry.path}\0${entry.reason}`, entry]),
    );
    return [...unique.values()].toSorted(
        (left, right) =>
            compareStrings(left.path, right.path) ||
            compareStrings(left.reason, right.reason),
    );
};

/** The diff's per-file sections, each starting at its `diff --git` header; earlier lines are dropped. */
const diffSections = (diff: string) => {
    const lines = diff
        .split("\n")
        .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
    const starts = lines.flatMap((line, index) =>
        line.startsWith("diff --git ") ? [index] : [],
    );
    return starts.map((start, position) =>
        lines.slice(start, starts[position + 1] ?? lines.length),
    );
};

const hasVerifiedDiffDeletion = (diff: string, path: string) => {
    const sections = diffSections(diff);
    const expectedHeader = `diff --git a/${path} b/${path}`;
    return sections.some(
        (section) =>
            section[0] === expectedHeader &&
            section.some((line) => line.startsWith("deleted file mode ")) &&
            section.some(
                (line) =>
                    line === `--- a/${path}` ||
                    line.startsWith(`--- a/${path}\t`),
            ) &&
            section.some(
                (line) =>
                    line === "+++ /dev/null" ||
                    line.startsWith("+++ /dev/null\t"),
            ),
    );
};

type ActualSource = SourceManifest["actualSources"][number];
type ManifestExclusion = SourceManifest["exclusions"][number];
type ManifestSnapshot = NonNullable<SourceManifest["snapshot"]>;

const compareExclusions = (left: ManifestExclusion, right: ManifestExclusion) =>
    compareStrings(left.path, right.path) ||
    compareStrings(left.reason, right.reason);

/** Describes each collected file; paths must be nonblank, unique, and exactly the reviewable paths. */
const actualSourcesFor = (input: ReviewInput) => {
    const actualSources = input.sourceContext
        .map((file) => ({
            id: `file:${file.path}`,
            path: file.path,
            byteLength: new TextEncoder().encode(file.content).byteLength,
            contentHash: hash(file.content),
            truncated: file.truncated,
        }))
        .toSorted((left, right) => compareStrings(left.path, right.path));
    const actualPaths = actualSources.map(({ path }) => path);
    if (
        actualPaths.some((path) => path.trim().length === 0) ||
        new Set(actualPaths).size !== actualPaths.length ||
        !sameStringSet(actualPaths, input.reviewablePaths)
    ) {
        throw new Error(
            "MECE actual sources do not match the reviewable source paths.",
        );
    }
    return actualSources;
};

/** A project review needs source files and no diff; a change review needs a diff. */
const assertReviewTarget = (
    input: ReviewInput,
    actualSources: readonly ActualSource[],
) => {
    if (input.source === "project") {
        if (actualSources.length === 0 || input.diff.length > 0) {
            throw new Error(
                "MECE project review requires source files and no diff target.",
            );
        }
    } else if (input.diff.length === 0) {
        throw new Error("MECE change review requires a non-empty diff target.");
    }
};

const changedPathsFor = (input: ReviewInput) => {
    const changedPaths = sortedUnique(input.changedPaths);
    if (
        changedPaths.length !== input.changedPaths.length ||
        input.changedPaths.some((path) => path.trim().length === 0)
    ) {
        throw new Error("MECE changed source paths are empty or duplicated.");
    }
    return changedPaths;
};

/** Without a snapshot, an unclassified changed path is accepted only as a verified diff deletion. */
const diffOnlyExclusions = (
    input: ReviewInput,
    changedPaths: readonly string[],
    classified: ReadonlySet<string>,
) =>
    changedPaths
        .filter((path) => !classified.has(path))
        .map((path): ManifestExclusion => {
            if (
                input.source !== "project" &&
                hasVerifiedDiffDeletion(input.diff, path)
            ) {
                return { path, reason: "diff-only" };
            }
            throw new Error(
                `MECE changed source ${path} is not collected or verifiably deleted.`,
            );
        });

const manifestExclusionsFor = (
    input: ReviewInput,
    snapshot: ManifestSnapshot | null,
    changedPaths: readonly string[],
    actualSources: readonly ActualSource[],
) => {
    const collected = exclusionsFor(input);
    if (snapshot !== null) return collected;
    const classified = new Set([
        ...actualSources.map(({ path }) => path),
        ...collected.map(({ path }) => path),
    ]);
    return [
        ...collected,
        ...diffOnlyExclusions(input, changedPaths, classified),
    ].toSorted(compareExclusions);
};

const expectedSourcesFor = (
    snapshot: ManifestSnapshot | null,
    classifiedPaths: readonly string[],
) => {
    const expectedSources =
        snapshot === null
            ? sortedUnique(classifiedPaths)
            : [...snapshot.expectedSources].toSorted(compareStrings);
    if (new Set(expectedSources).size !== expectedSources.length) {
        throw new Error("MECE expected source paths contain duplicates.");
    }
    return expectedSources;
};

/** An attached snapshot must be unaltered and bind this input's target and file hashes. */
const assertSnapshotMatchesInput = (
    input: ReviewInput,
    snapshot: ManifestSnapshot,
    actualSources: readonly ActualSource[],
) => {
    assertReviewSnapshotUnchanged(input, input);
    if (
        snapshot.source !== input.source ||
        snapshot.diffHash !== hash(input.diff)
    ) {
        throw new Error(
            "MECE source snapshot does not match the supplied input.",
        );
    }
    if (
        !sameStringSet(
            snapshot.files.map(({ path }) => path),
            actualSources.map(({ path }) => path),
        )
    ) {
        throw new Error(
            "MECE snapshot actual files do not match the supplied source context.",
        );
    }
    const snapshotHashByPath = new Map(
        snapshot.files.map(({ path, contentHash }) => [path, contentHash]),
    );
    for (const file of actualSources) {
        if (snapshotHashByPath.get(file.path) !== file.contentHash) {
            throw new Error(
                `MECE snapshot content hash does not match ${file.path}.`,
            );
        }
    }
};

/** Every expected source, including each changed path, is classified exactly once. */
const assertClassifiedExactlyOnce = (
    expectedSources: readonly string[],
    changedPaths: readonly string[],
    classifications: readonly string[],
    message: string,
) => {
    if (
        !changedPaths.every((path) => expectedSources.includes(path)) ||
        !sameStringSet(expectedSources, classifications) ||
        classifications.length !== expectedSources.length
    ) {
        throw new Error(message);
    }
};

const diffEvidenceFor = (input: ReviewInput) =>
    input.source === "project"
        ? null
        : {
              byteLength: new TextEncoder().encode(input.diff).byteLength,
              contentHash: hash(input.diff),
          };

const assertManifestClassification = (context: {
    readonly input: ReviewInput;
    readonly snapshot: ManifestSnapshot | null;
    readonly actualSources: readonly ActualSource[];
    readonly exclusions: readonly ManifestExclusion[];
    readonly expectedSources: readonly string[];
    readonly changedPaths: readonly string[];
}) => {
    const {
        input,
        snapshot,
        actualSources,
        exclusions,
        expectedSources,
        changedPaths,
    } = context;
    if (snapshot === null) {
        assertClassifiedExactlyOnce(
            expectedSources,
            changedPaths,
            [
                ...actualSources.map(({ path }) => path),
                ...exclusions.map(({ path }) => path),
            ],
            "MECE expected sources are not classified exactly once.",
        );
        return;
    }
    assertSnapshotMatchesInput(input, snapshot, actualSources);
    assertClassifiedExactlyOnce(
        expectedSources,
        changedPaths,
        [
            ...snapshot.files.map(({ path }) => path),
            ...snapshot.exclusions.map(({ path }) => path),
        ],
        "MECE snapshot expected sources are not classified exactly once.",
    );
};

/**
 * Builds the source manifest that binds one review input: collected files,
 * exclusions, changed paths, and the attached snapshot when one exists. Every
 * expected source must be classified exactly once; anything else throws.
 */
export const buildSourceManifest = (input: ReviewInput) => {
    const actualSources = actualSourcesFor(input);
    assertReviewTarget(input, actualSources);
    const snapshot =
        input.snapshot === undefined ? null : structuredClone(input.snapshot);
    const changedPaths = changedPathsFor(input);
    const actualPaths = actualSources.map(({ path }) => path);
    const exclusions = manifestExclusionsFor(
        input,
        snapshot,
        changedPaths,
        actualSources,
    );
    const expectedSources = expectedSourcesFor(snapshot, [
        ...changedPaths,
        ...actualPaths,
        ...exclusions.map(({ path }) => path),
    ]);
    assertManifestClassification({
        input,
        snapshot,
        actualSources,
        exclusions,
        expectedSources,
        changedPaths,
    });

    const diff = diffEvidenceFor(input);
    const manifestBody = {
        source: input.source,
        snapshot,
        changedPaths,
        snapshotHash:
            snapshot?.hash ??
            hashJson({
                source: input.source,
                changedPaths,
                expectedSources,
                actualSources,
                exclusions,
                diff,
            }),
        expectedSources,
        actualSources,
        exclusions,
        diff,
    };
    return {
        ...manifestBody,
        hash: hashJson(manifestBody),
    } satisfies SourceManifest;
};
