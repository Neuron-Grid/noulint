import { fail } from "@/src/review/audit/integrity.ts";

export type CoreRange = {
    start: number;
    end: number;
    contextStart?: number;
    contextEnd?: number;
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

    for (const range of ranges) {
        const hasContextStart = range.contextStart !== undefined;
        const hasContextEnd = range.contextEnd !== undefined;
        if (
            !Number.isSafeInteger(range.start) ||
            !Number.isSafeInteger(range.end) ||
            range.start < 0 ||
            range.end < range.start ||
            range.end > byteLength
        ) {
            fail("ranges", "a core range is invalid.");
        }
        if (hasContextStart !== hasContextEnd) {
            fail("ranges", "a context range must include both bounds.");
        }
        if (
            range.contextStart !== undefined &&
            range.contextEnd !== undefined
        ) {
            const contextStart = range.contextStart;
            const contextEnd = range.contextEnd;
            if (
                !Number.isSafeInteger(contextStart) ||
                !Number.isSafeInteger(contextEnd) ||
                contextStart < 0 ||
                contextEnd > byteLength ||
                contextStart > range.start ||
                contextEnd < range.end ||
                contextEnd < contextStart
            ) {
                fail("ranges", "a context range is invalid.");
            }
        }
    }

    if (byteLength === 0) {
        if (
            ranges.length !== 1 ||
            ranges[0]?.start !== 0 ||
            ranges[0]?.end !== 0
        ) {
            fail("ranges", "an empty source requires one `[0, 0)` core range.");
        }
        return;
    }

    const orderedRanges = [...ranges].sort(
        (left, right) => left.start - right.start || left.end - right.end,
    );
    let coveredThrough = 0;
    for (const range of orderedRanges) {
        if (range.start < coveredThrough) {
            fail("ranges", "core ranges overlap or are duplicated.");
        }
        if (range.start > coveredThrough) {
            fail("ranges", "core ranges leave source bytes uncovered.");
        }
        if (range.start === range.end) {
            fail(
                "ranges",
                "a non-empty source cannot contain an empty core range.",
            );
        }
        coveredThrough = range.end;
    }
    if (coveredThrough !== byteLength) {
        fail("ranges", "core ranges do not cover the source end.");
    }
};
