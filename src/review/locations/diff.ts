import {
    parseDiffFilePaths,
    parsePatchMarker,
    withoutCarriageReturn,
} from "@/src/review/locations/diff-paths.ts";
import type {
    ReviewLocation,
    ReviewLocationCandidate,
} from "@/src/type/review/details.ts";

type LocationCandidate = Omit<ReviewLocationCandidate, "id">;

/**
 * One run of consecutive removed and added lines, from its first to its last
 * body index; only "No newline" markers can lie between them.
 */
type HunkBlock = {
    oldStart: number;
    newStart: number;
    oldCount: number;
    newCount: number;
    firstIndex: number;
    lastIndex: number;
};

const NO_NEWLINE_MARKER = "\\ No newline at end of file";

type HunkRange = {
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
};

/** A parsed hunk's change-block candidates and the line after each side, or an unsupported hunk. */
type ParsedHunk =
    | {
          status: "parsed";
          candidates: LocationCandidate[];
          oldEnd: number;
          newEnd: number;
      }
    | { status: "unsupported" };

const UNSUPPORTED_HUNK: ParsedHunk = { status: "unsupported" };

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

const parseHunkRange = (line: string): HunkRange | null => {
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

/** Lines consumed so far on each side, the open change block, and the closed blocks. */
type HunkScan = {
    status: "scanning";
    oldUsed: number;
    newUsed: number;
    open: HunkBlock | null;
    blocks: readonly HunkBlock[];
};

type HunkScanState = HunkScan | { status: "invalid" };

const INVALID_SCAN: HunkScanState = { status: "invalid" };

const closeBlock = (scan: HunkScan): HunkScan =>
    scan.open === null
        ? scan
        : { ...scan, open: null, blocks: [...scan.blocks, scan.open] };

/** Adds a removed (`old`) or added (`new`) line at `index` to the open block. */
const extendBlock = (
    scan: HunkScan,
    range: HunkRange,
    side: "old" | "new",
    index: number,
): HunkScanState => {
    const used = side === "old" ? scan.oldUsed : scan.newUsed;
    const limit = side === "old" ? range.oldCount : range.newCount;
    if (used >= limit) return INVALID_SCAN;
    const open = scan.open ?? {
        oldStart: range.oldStart + scan.oldUsed,
        newStart: range.newStart + scan.newUsed,
        oldCount: 0,
        newCount: 0,
        firstIndex: index,
        lastIndex: index,
    };
    return side === "old"
        ? {
              ...scan,
              oldUsed: scan.oldUsed + 1,
              open: { ...open, oldCount: open.oldCount + 1, lastIndex: index },
          }
        : {
              ...scan,
              newUsed: scan.newUsed + 1,
              open: { ...open, newCount: open.newCount + 1, lastIndex: index },
          };
};

/** Advances the scan by one body line; after both counts are complete only blank lines may follow. */
const scanHunkLine = (
    state: HunkScanState,
    rawLine: string,
    index: number,
    range: HunkRange,
): HunkScanState => {
    if (state.status === "invalid") return state;
    const line = withoutCarriageReturn(rawLine);
    if (line === NO_NEWLINE_MARKER) return state;
    if (state.oldUsed === range.oldCount && state.newUsed === range.newCount)
        return line === "" ? state : INVALID_SCAN;
    switch (rawLine[0]) {
        case " ":
            if (
                state.oldUsed >= range.oldCount ||
                state.newUsed >= range.newCount
            )
                return INVALID_SCAN;
            return {
                ...closeBlock(state),
                oldUsed: state.oldUsed + 1,
                newUsed: state.newUsed + 1,
            };
        case "-":
            return extendBlock(state, range, "old", index);
        case "+":
            return extendBlock(state, range, "new", index);
        default:
            return INVALID_SCAN;
    }
};

/** The block's old and new locations; a block on a side without a path has no location there. */
const blockLocations = (
    block: HunkBlock,
    oldPath: string | null,
    newPath: string | null,
): ReviewLocation[] => [
    ...(block.oldCount > 0 && oldPath !== null
        ? [
              {
                  path: oldPath,
                  side: "old" as const,
                  startLine: block.oldStart,
                  endLine: block.oldStart + block.oldCount - 1,
              },
          ]
        : []),
    ...(block.newCount > 0 && newPath !== null
        ? [
              {
                  path: newPath,
                  side: "new" as const,
                  startLine: block.newStart,
                  endLine: block.newStart + block.newCount - 1,
              },
          ]
        : []),
];

const parseHunk = (
    header: string,
    body: readonly string[],
    oldPath: string | null,
    newPath: string | null,
): ParsedHunk => {
    const range = parseHunkRange(header);
    if (
        range === null ||
        (oldPath === null && range.oldCount !== 0) ||
        (newPath === null && range.newCount !== 0)
    ) {
        return UNSUPPORTED_HUNK;
    }
    const initial: HunkScanState = {
        status: "scanning",
        oldUsed: 0,
        newUsed: 0,
        open: null,
        blocks: [],
    };
    const scanned = body.reduce<HunkScanState>(
        (state, rawLine, index) => scanHunkLine(state, rawLine, index, range),
        initial,
    );
    if (scanned.status === "invalid") return UNSUPPORTED_HUNK;
    const { oldUsed, newUsed, blocks } = closeBlock(scanned);
    if (
        oldUsed !== range.oldCount ||
        newUsed !== range.newCount ||
        blocks.length === 0
    ) {
        return UNSUPPORTED_HUNK;
    }
    const located = blocks.map((block) => ({
        locations: blockLocations(block, oldPath, newPath),
        content: body
            .slice(block.firstIndex, block.lastIndex + 1)
            .filter((line) => withoutCarriageReturn(line) !== NO_NEWLINE_MARKER)
            .join("\n"),
    }));
    if (located.some(({ locations }) => locations.length === 0))
        return UNSUPPORTED_HUNK;
    return {
        status: "parsed",
        candidates: located,
        oldEnd: range.oldStart + range.oldCount,
        newEnd: range.newStart + range.newCount,
    };
};

type PatchMarker = ReturnType<typeof parsePatchMarker>;

/** The prelude's `---`/`+++` markers; a repeated, unparsable, or non-metadata line is unsupported. */
const preludeMarkers = (prelude: readonly string[]) => {
    const lines = prelude.map((rawLine) => ({
        rawLine,
        line: withoutCarriageReturn(rawLine),
    }));
    const oldLines = lines.filter(({ line }) => line.startsWith("--- "));
    const newLines = lines.filter(({ line }) => line.startsWith("+++ "));
    const oldMarker: PatchMarker =
        oldLines[0] === undefined
            ? null
            : parsePatchMarker(oldLines[0].rawLine, "a");
    const newMarker: PatchMarker =
        newLines[0] === undefined
            ? null
            : parsePatchMarker(newLines[0].rawLine, "b");
    const oldMarkerFound = oldLines.length > 0;
    const newMarkerFound = newLines.length > 0;
    const unsupported =
        oldLines.length > 1 ||
        newLines.length > 1 ||
        (oldMarkerFound && oldMarker === null) ||
        (newMarkerFound && newMarker === null) ||
        lines.some(
            ({ line }) =>
                !line.startsWith("--- ") &&
                !line.startsWith("+++ ") &&
                !isGitMetadata(line),
        );
    return {
        oldMarker,
        newMarker,
        oldMarkerFound,
        newMarkerFound,
        unsupported,
    };
};

/** Markers must pair, accompany hunks, and agree with the header paths. */
const markerPathsMatch = (
    oldMarker: NonNullable<PatchMarker>,
    newMarker: NonNullable<PatchMarker>,
    paths: { oldPath: string; newPath: string },
) =>
    (oldMarker.path === null || oldMarker.path === paths.oldPath) &&
    (newMarker.path === null || newMarker.path === paths.newPath) &&
    (paths.oldPath === paths.newPath ||
        (oldMarker.path !== null && newMarker.path !== null));

const markersAreConsistent = (
    markers: ReturnType<typeof preludeMarkers>,
    paths: { oldPath: string; newPath: string },
    hasHunks: boolean,
) => {
    const { oldMarker, newMarker, oldMarkerFound, newMarkerFound } = markers;
    if (oldMarkerFound !== newMarkerFound) return false;
    if (!oldMarkerFound) return !hasHunks;
    if (oldMarker === null || newMarker === null) return false;
    return markerPathsMatch(oldMarker, newMarker, paths);
};

type HunkFold = {
    candidates: readonly LocationCandidate[];
    unsupported: boolean;
    previousOldEnd: number | undefined;
    previousNewEnd: number | undefined;
};

/** Adds one hunk's candidates; an invalid or out-of-order hunk is skipped and marks the section unsupported. */
const foldHunk = (
    fold: HunkFold,
    hunkInput: Readonly<{ header: string; body: readonly string[] }>,
    paths: Readonly<{ oldPath: string | null; newPath: string | null }>,
): HunkFold => {
    const { header, body } = hunkInput;
    const { oldPath, newPath } = paths;
    const unsupported = { ...fold, unsupported: true };
    if (withoutCarriageReturn(header).startsWith("@@@")) return unsupported;
    const hunk = parseHunk(header, body, oldPath, newPath);
    if (hunk.status === "unsupported") return unsupported;
    const range = parseHunkRange(header);
    if (
        range === null ||
        (fold.previousOldEnd !== undefined &&
            range.oldStart < fold.previousOldEnd) ||
        (fold.previousNewEnd !== undefined &&
            range.newStart < fold.previousNewEnd)
    ) {
        return unsupported;
    }
    return {
        candidates: [...fold.candidates, ...hunk.candidates],
        unsupported: fold.unsupported,
        previousOldEnd: hunk.oldEnd,
        previousNewEnd: hunk.newEnd,
    };
};

const isBinarySection = (lines: readonly string[]) =>
    lines.some((line) => {
        const syntax = withoutCarriageReturn(line);
        return (
            syntax.startsWith("Binary files ") || syntax === "GIT binary patch"
        );
    });

const UNSUPPORTED_SECTION = { candidates: [], unsupported: true };

export const parseDiffSection = (
    lines: readonly string[],
    changedPaths: ReadonlySet<string>,
    unanchoredPaths: ReadonlySet<string>,
): { candidates: LocationCandidate[]; unsupported: boolean } => {
    const firstLine = lines[0];
    if (firstLine === undefined || !firstLine.startsWith("diff --git "))
        return UNSUPPORTED_SECTION;
    const paths = parseDiffFilePaths(firstLine, changedPaths);
    if (
        paths === null ||
        unanchoredPaths.has(paths.oldPath) ||
        unanchoredPaths.has(paths.newPath) ||
        isBinarySection(lines)
    )
        return UNSUPPORTED_SECTION;

    const hunkStarts = lines.flatMap((line, index) =>
        index > 0 && withoutCarriageReturn(line).startsWith("@@")
            ? [index]
            : [],
    );
    const markers = preludeMarkers(
        lines.slice(1, hunkStarts[0] ?? lines.length),
    );
    if (!markersAreConsistent(markers, paths, hunkStarts.length > 0))
        return UNSUPPORTED_SECTION;
    if (hunkStarts.length === 0)
        return { candidates: [], unsupported: markers.unsupported };

    const oldPath = markers.oldMarker?.path ?? null;
    const newPath = markers.newMarker?.path ?? null;
    const folded = hunkStarts.reduce<HunkFold>(
        (fold, start, position) =>
            foldHunk(
                fold,
                {
                    header: lines[start] ?? "",
                    body: lines.slice(
                        start + 1,
                        hunkStarts[position + 1] ?? lines.length,
                    ),
                },
                { oldPath, newPath },
            ),
        {
            candidates: [],
            unsupported: markers.unsupported,
            previousOldEnd: undefined,
            previousNewEnd: undefined,
        },
    );
    return {
        candidates: [...folded.candidates],
        unsupported: folded.unsupported,
    };
};

/** Splits a diff at its `diff ` headers; non-blank text before the first header is unsupported. */
export const splitDiffSections = (diff: string) => {
    const lines = diff.split("\n");
    if (diff.endsWith("\n")) lines.pop();
    const starts = lines.flatMap((line, index) =>
        withoutCarriageReturn(line).startsWith("diff ") ? [index] : [],
    );
    const prelude = lines.slice(0, starts[0] ?? lines.length);
    const sections = starts.map((start, position) =>
        lines.slice(start, starts[position + 1] ?? lines.length),
    );
    return {
        sections,
        unsupported:
            prelude.some((line) => withoutCarriageReturn(line) !== "") ||
            (sections.length === 0 && diff.length > 0),
    };
};
