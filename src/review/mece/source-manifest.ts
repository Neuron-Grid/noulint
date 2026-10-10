import { compareStrings, hash, hashJson } from "@/src/review/audit-value.ts";
import { assertReviewSnapshotUnchanged } from "@/src/review/snapshot.ts";
import type {
    ReviewInput,
    ReviewSnapshotExclusion,
} from "@/src/type/review/source.ts";
import { sameStringSet, sortedUnique } from "./identifiers.ts";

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

const hasVerifiedDiffDeletion = (diff: string, path: string) => {
    const sections: string[][] = [];
    for (const line of diff.split("\n")) {
        const normalizedLine = line.endsWith("\r") ? line.slice(0, -1) : line;
        if (normalizedLine.startsWith("diff --git "))
            sections.push([normalizedLine]);
        else sections.at(-1)?.push(normalizedLine);
    }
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

export const buildSourceManifest = (input: ReviewInput) => {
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

    if (input.source === "project") {
        if (actualSources.length === 0 || input.diff.length > 0) {
            throw new Error(
                "MECE project review requires source files and no diff target.",
            );
        }
    } else if (input.diff.length === 0) {
        throw new Error("MECE change review requires a non-empty diff target.");
    }

    const snapshot =
        input.snapshot === undefined ? null : structuredClone(input.snapshot);
    const exclusions = exclusionsFor(input);
    const changedPaths = sortedUnique(input.changedPaths);
    if (
        changedPaths.length !== input.changedPaths.length ||
        input.changedPaths.some((path) => path.trim().length === 0)
    ) {
        throw new Error("MECE changed source paths are empty or duplicated.");
    }
    const classifiedBeforeDeletion = new Set([
        ...actualPaths,
        ...exclusions.map(({ path }) => path),
    ]);
    if (snapshot === null) {
        for (const path of changedPaths) {
            if (classifiedBeforeDeletion.has(path)) continue;
            if (
                input.source !== "project" &&
                hasVerifiedDiffDeletion(input.diff, path)
            ) {
                exclusions.push({ path, reason: "diff-only" });
                classifiedBeforeDeletion.add(path);
                continue;
            }
            throw new Error(
                `MECE changed source ${path} is not collected or verifiably deleted.`,
            );
        }
    }
    exclusions.sort(
        (left, right) =>
            compareStrings(left.path, right.path) ||
            compareStrings(left.reason, right.reason),
    );
    const expectedSources =
        snapshot === null
            ? sortedUnique([
                  ...changedPaths,
                  ...actualPaths,
                  ...exclusions.map(({ path }) => path),
              ])
            : [...snapshot.expectedSources].toSorted(compareStrings);
    if (new Set(expectedSources).size !== expectedSources.length) {
        throw new Error("MECE expected source paths contain duplicates.");
    }
    if (snapshot !== null) {
        assertReviewSnapshotUnchanged(input, input);
        if (
            snapshot.source !== input.source ||
            snapshot.diffHash !== hash(input.diff)
        ) {
            throw new Error(
                "MECE source snapshot does not match the supplied input.",
            );
        }
        const snapshotFiles = snapshot.files.toSorted((left, right) =>
            compareStrings(left.path, right.path),
        );
        if (
            !sameStringSet(
                snapshotFiles.map(({ path }) => path),
                actualPaths,
            )
        ) {
            throw new Error(
                "MECE snapshot actual files do not match the supplied source context.",
            );
        }
        for (const file of actualSources) {
            const snapshotFile = snapshotFiles.find(
                ({ path }) => path === file.path,
            );
            if (
                snapshotFile === undefined ||
                snapshotFile.contentHash !== file.contentHash
            ) {
                throw new Error(
                    `MECE snapshot content hash does not match ${file.path}.`,
                );
            }
        }
        const classifications = [
            ...snapshot.files.map(({ path }) => path),
            ...snapshot.exclusions.map(({ path }) => path),
        ];
        if (
            !changedPaths.every((path) => expectedSources.includes(path)) ||
            !sameStringSet(expectedSources, classifications) ||
            classifications.length !== expectedSources.length
        ) {
            throw new Error(
                "MECE snapshot expected sources are not classified exactly once.",
            );
        }
    } else {
        const classifications = [
            ...actualPaths,
            ...exclusions.map(({ path }) => path),
        ];
        if (
            !changedPaths.every((path) => expectedSources.includes(path)) ||
            !sameStringSet(expectedSources, classifications) ||
            classifications.length !== expectedSources.length
        ) {
            throw new Error(
                "MECE expected sources are not classified exactly once.",
            );
        }
    }

    const diff =
        input.source === "project"
            ? null
            : {
                  byteLength: new TextEncoder().encode(input.diff).byteLength,
                  contentHash: hash(input.diff),
              };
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
