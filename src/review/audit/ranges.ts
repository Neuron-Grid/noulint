import { fail } from "@/src/review/audit/integrity.ts";

export type CoreRange = {
    start: number;
    end: number;
    contextStart?: number;
    contextEnd?: number;
};

const isOffset = (value: number, byteLength: number) =>
    Number.isSafeInteger(value) && value >= 0 && value <= byteLength;

/** A core range lies within the source; its optional context contains it. */
const assertRangeBounds = (range: CoreRange, byteLength: number) => {
    if (
        !isOffset(range.start, byteLength) ||
        !isOffset(range.end, byteLength) ||
        range.end < range.start
    ) {
        fail("ranges", "a core range is invalid.");
    }
    const { contextStart, contextEnd } = range;
    if ((contextStart === undefined) !== (contextEnd === undefined)) {
        fail("ranges", "a context range must include both bounds.");
    }
    if (
        contextStart !== undefined &&
        contextEnd !== undefined &&
        (!isOffset(contextStart, byteLength) ||
            !isOffset(contextEnd, byteLength) ||
            contextStart > range.start ||
            contextEnd < range.end ||
            contextEnd < contextStart)
    ) {
        fail("ranges", "a context range is invalid.");
    }
};

/** Ordered non-empty core ranges must tile `[0, byteLength)` without gaps or overlaps. */
const assertTiledCoverage = (
    byteLength: number,
    ranges: readonly CoreRange[],
) => {
    const coveredThrough = ranges
        .toSorted(
            (left, right) => left.start - right.start || left.end - right.end,
        )
        .reduce((covered, range) => {
            if (range.start < covered) {
                fail("ranges", "core ranges overlap or are duplicated.");
            }
            if (range.start > covered) {
                fail("ranges", "core ranges leave source bytes uncovered.");
            }
            if (range.start === range.end) {
                fail(
                    "ranges",
                    "a non-empty source cannot contain an empty core range.",
                );
            }
            return range.end;
        }, 0);
    if (coveredThrough !== byteLength) {
        fail("ranges", "core ranges do not cover the source end.");
    }
};

/**
 * Validates that half-open core ranges cover every source byte exactly once.
 * Context ranges, when present, must contain their core and may overlap other contexts.
 * An empty source is represented by exactly one `[0, 0)` core range.
 */
export const validateCoreRanges = (
    byteLength: number,
    ranges: readonly CoreRange[],
) => {
    if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
        fail("ranges", "the source byte length is invalid.");
    }
    if (ranges.length === 0) {
        fail("ranges", "core ranges do not cover the source.");
    }
    for (const range of ranges) assertRangeBounds(range, byteLength);
    if (byteLength > 0) {
        assertTiledCoverage(byteLength, ranges);
        return;
    }
    if (ranges.length !== 1 || ranges[0]?.start !== 0 || ranges[0]?.end !== 0) {
        fail("ranges", "an empty source requires one `[0, 0)` core range.");
    }
};
