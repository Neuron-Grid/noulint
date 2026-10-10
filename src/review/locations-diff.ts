import {
    parseDiffFilePaths,
    parsePatchMarker,
    withoutCarriageReturn,
} from "@/src/review/locations-diff-paths.ts";
import type {
    ReviewLocation,
    ReviewLocationCandidate,
} from "@/src/type/review/details.ts";

type LocationCandidate = Omit<ReviewLocationCandidate, "id">;
type HunkBlock = {
    oldStart: number;
    newStart: number;
    oldCount: number;
    newCount: number;
    lines: string[];
};

const isGitMetadata = (line: string) =>
    line === "" ||
    [
        "index ",
        "old mode ",
        "new mode ",
        "new file mode ",
        "deleted file mode ",
        "similarity index ",
        "dissimilarity index ",
        "rename from ",
        "rename to ",
        "copy from ",
        "copy to ",
    ].some((prefix) => line.startsWith(prefix));

const parseHunkRange = (line: string) => {
    const match = withoutCarriageReturn(line).match(
        /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/,
    );
    if (match === null) return null;

    const oldStart = Number(match[1]);
    const oldCount = match[2] === undefined ? 1 : Number(match[2]);
    const newStart = Number(match[3]);
    const newCount = match[4] === undefined ? 1 : Number(match[4]);
    const oldEnd = oldStart + oldCount;
    const newEnd = newStart + newCount;

    if (
        !Number.isSafeInteger(oldStart) ||
        !Number.isSafeInteger(oldCount) ||
        !Number.isSafeInteger(newStart) ||
        !Number.isSafeInteger(newCount) ||
        oldCount < 0 ||
        newCount < 0 ||
        (oldCount > 0 && oldStart < 1) ||
        (oldCount === 0 && oldStart < 0) ||
        (newCount > 0 && newStart < 1) ||
        (newCount === 0 && newStart < 0) ||
        !Number.isSafeInteger(oldEnd) ||
        !Number.isSafeInteger(newEnd)
    ) {
        return null;
    }

    return { oldStart, oldCount, newStart, newCount };
};

const parseHunk = (
    header: string,
    body: readonly string[],
    oldPath: string | null,
    newPath: string | null,
) => {
    const range = parseHunkRange(header);
    if (
        range === null ||
        (oldPath === null && range.oldCount !== 0) ||
        (newPath === null && range.newCount !== 0)
    ) {
        return null;
    }

    let oldUsed = 0;
    let newUsed = 0;
    let oldLine = range.oldStart;
    let newLine = range.newStart;
    let current: HunkBlock | null = null;
    const blocks: HunkBlock[] = [];

    const flushBlock = () => {
        if (current !== null) blocks.push(current);
        current = null;
    };

    for (const rawLine of body) {
        const line = withoutCarriageReturn(rawLine);
        if (line === "\\ No newline at end of file") continue;

        if (oldUsed === range.oldCount && newUsed === range.newCount) {
            if (line === "") continue;
            return null;
        }

        switch (rawLine[0]) {
            case " ":
                if (oldUsed >= range.oldCount || newUsed >= range.newCount) {
                    return null;
                }
                flushBlock();
                oldUsed += 1;
                newUsed += 1;
                oldLine += 1;
                newLine += 1;
                continue;
            case "-":
                if (oldUsed >= range.oldCount) return null;
                current ??= {
                    oldStart: oldLine,
                    newStart: newLine,
                    oldCount: 0,
                    newCount: 0,
                    lines: [],
                };
                current.oldCount += 1;
                current.lines.push(rawLine);
                oldUsed += 1;
                oldLine += 1;
                continue;
            case "+":
                if (newUsed >= range.newCount) return null;
                current ??= {
                    oldStart: oldLine,
                    newStart: newLine,
                    oldCount: 0,
                    newCount: 0,
                    lines: [],
                };
                current.newCount += 1;
                current.lines.push(rawLine);
                newUsed += 1;
                newLine += 1;
                continue;
            default:
                return null;
        }
    }

    flushBlock();
    if (
        oldUsed !== range.oldCount ||
        newUsed !== range.newCount ||
        blocks.length === 0
    ) {
        return null;
    }

    const candidates: LocationCandidate[] = [];
    for (const block of blocks) {
        const locations: ReviewLocation[] = [];
        if (block.oldCount > 0 && oldPath !== null) {
            locations.push({
                path: oldPath,
                side: "old",
                startLine: block.oldStart,
                endLine: block.oldStart + block.oldCount - 1,
            });
        }
        if (block.newCount > 0 && newPath !== null) {
            locations.push({
                path: newPath,
                side: "new",
                startLine: block.newStart,
                endLine: block.newStart + block.newCount - 1,
            });
        }
        if (locations.length === 0) return null;
        candidates.push({ locations, content: block.lines.join("\n") });
    }

    return {
        candidates,
        oldEnd: range.oldStart + range.oldCount,
        newEnd: range.newStart + range.newCount,
    };
};

export const parseDiffSection = (
    lines: readonly string[],
    changedPaths: ReadonlySet<string>,
    unanchoredPaths: ReadonlySet<string>,
) => {
    const firstLine = lines[0];
    if (firstLine === undefined || !firstLine.startsWith("diff --git ")) {
        return { candidates: [], unsupported: true };
    }

    const paths = parseDiffFilePaths(firstLine, changedPaths);
    if (paths === null) return { candidates: [], unsupported: true };

    if (
        unanchoredPaths.has(paths.oldPath) ||
        unanchoredPaths.has(paths.newPath)
    ) {
        return { candidates: [], unsupported: true };
    }

    const binary = lines.some((line) => {
        const syntax = withoutCarriageReturn(line);
        return (
            syntax.startsWith("Binary files ") || syntax === "GIT binary patch"
        );
    });
    if (binary) return { candidates: [], unsupported: true };

    const hunkStarts: number[] = [];
    for (let index = 1; index < lines.length; index += 1) {
        const line = lines[index];
        if (
            line !== undefined &&
            withoutCarriageReturn(line).startsWith("@@")
        ) {
            hunkStarts.push(index);
        }
    }

    const preludeEnd = hunkStarts[0] ?? lines.length;
    let oldMarker: { path: string | null } | null = null;
    let newMarker: { path: string | null } | null = null;
    let oldMarkerFound = false;
    let newMarkerFound = false;
    let unsupported = false;

    for (let index = 1; index < preludeEnd; index += 1) {
        const rawLine = lines[index];
        if (rawLine === undefined) continue;
        const line = withoutCarriageReturn(rawLine);

        if (line.startsWith("--- ")) {
            if (oldMarkerFound) {
                unsupported = true;
                continue;
            }
            oldMarkerFound = true;
            oldMarker = parsePatchMarker(rawLine, "a");
            if (oldMarker === null) unsupported = true;
            continue;
        }

        if (line.startsWith("+++ ")) {
            if (newMarkerFound) {
                unsupported = true;
                continue;
            }
            newMarkerFound = true;
            newMarker = parsePatchMarker(rawLine, "b");
            if (newMarker === null) unsupported = true;
            continue;
        }

        if (!isGitMetadata(line)) unsupported = true;
    }

    const hasHunks = hunkStarts.length > 0;
    if (
        oldMarkerFound !== newMarkerFound ||
        (hasHunks && (!oldMarkerFound || !newMarkerFound)) ||
        (oldMarkerFound && oldMarker === null) ||
        (newMarkerFound && newMarker === null)
    ) {
        return { candidates: [], unsupported: true };
    }

    if (oldMarkerFound && newMarkerFound) {
        if (
            (oldMarker?.path !== null && oldMarker?.path !== paths.oldPath) ||
            (newMarker?.path !== null && newMarker?.path !== paths.newPath) ||
            (paths.oldPath !== paths.newPath &&
                (oldMarker?.path === null || newMarker?.path === null))
        ) {
            return { candidates: [], unsupported: true };
        }
    }

    if (!hasHunks) return { candidates: [], unsupported };

    const oldPath = oldMarker?.path ?? null;
    const newPath = newMarker?.path ?? null;
    const candidates: LocationCandidate[] = [];
    let previousOldEnd: number | undefined;
    let previousNewEnd: number | undefined;

    for (let index = 0; index < hunkStarts.length; index += 1) {
        const start = hunkStarts[index];
        if (start === undefined) continue;
        const end = hunkStarts[index + 1] ?? lines.length;
        const header = lines[start];
        if (
            header === undefined ||
            withoutCarriageReturn(header).startsWith("@@@")
        ) {
            unsupported = true;
            continue;
        }

        const body = lines.slice(start + 1, end);
        const hunk = parseHunk(header, body, oldPath, newPath);
        if (hunk === null) {
            unsupported = true;
            continue;
        }

        const range = parseHunkRange(header);
        if (
            range === null ||
            (previousOldEnd !== undefined && range.oldStart < previousOldEnd) ||
            (previousNewEnd !== undefined && range.newStart < previousNewEnd)
        ) {
            unsupported = true;
            continue;
        }

        candidates.push(...hunk.candidates);
        previousOldEnd = hunk.oldEnd;
        previousNewEnd = hunk.newEnd;
    }

    return { candidates, unsupported };
};

export const splitDiffSections = (diff: string) => {
    const lines = diff.split("\n");
    if (diff.endsWith("\n")) lines.pop();

    const sections: string[][] = [];
    let current: string[] | null = null;
    let unsupported = false;

    for (const line of lines) {
        if (withoutCarriageReturn(line).startsWith("diff ")) {
            if (current !== null) sections.push(current);
            current = [line];
            continue;
        }

        if (current === null) {
            if (withoutCarriageReturn(line) !== "") unsupported = true;
            continue;
        }

        current.push(line);
    }

    if (current !== null) sections.push(current);
    if (sections.length === 0 && diff.length > 0) unsupported = true;
    return { sections, unsupported };
};
