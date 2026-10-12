import {
    type AuditCheck,
    assertCheck,
    failedCheck,
    firstFailedCheck,
    PASSED,
} from "@/src/review/audit/integrity.ts";

export type CoreRange = {
    start: number;
    end: number;
    contextStart?: number;
    contextEnd?: number;
};

const isOffset = (value: number, byteLength: number) =>
    Number.isSafeInteger(value) && value >= 0 && value <= byteLength;

/** A core range lies within the source; its optional context contains it. */
const rangeBoundsCheck = (range: CoreRange, byteLength: number): AuditCheck => {
    if (
        !isOffset(range.start, byteLength) ||
        !isOffset(range.end, byteLength) ||
        range.end < range.start
    )
        return failedCheck("ranges", "a core range is invalid.");
    const { contextStart, contextEnd } = range;
    if ((contextStart === undefined) !== (contextEnd === undefined))
        return failedCheck(
            "ranges",
            "a context range must include both bounds.",
        );
    if (
        contextStart !== undefined &&
        contextEnd !== undefined &&
        (!isOffset(contextStart, byteLength) ||
            !isOffset(contextEnd, byteLength) ||
            contextStart > range.start ||
            contextEnd < range.end ||
            contextEnd < contextStart)
    )
        return failedCheck("ranges", "a context range is invalid.");
    return PASSED;
};

/** The next core range in byte order must start exactly at `covered` and be non-empty. */
const seamCheck = (covered: number, range: CoreRange): AuditCheck => {
    if (range.start < covered)
        return failedCheck("ranges", "core ranges overlap or are duplicated.");
    if (range.start > covered)
        return failedCheck(
            "ranges",
            "core ranges leave source bytes uncovered.",
        );
    if (range.start === range.end)
        return failedCheck(
            "ranges",
            "a non-empty source cannot contain an empty core range.",
        );
    return PASSED;
};

/** Ordered non-empty core ranges must tile `[0, byteLength)` without gaps or overlaps. */
const tiledCoverageCheck = (
    byteLength: number,
    ranges: readonly CoreRange[],
): AuditCheck => {
    const tiled = ranges
        .toSorted(
            (left, right) => left.start - right.start || left.end - right.end,
        )
        .reduce<{ covered: number; check: AuditCheck }>(
            (state, range) =>
                state.check.ok
                    ? {
                          covered: range.end,
                          check: seamCheck(state.covered, range),
                      }
                    : state,
            { covered: 0, check: PASSED },
        );
    if (!tiled.check.ok) return tiled.check;
    return tiled.covered === byteLength
        ? PASSED
        : failedCheck("ranges", "core ranges do not cover the source end.");
};

/**
 * Checks that half-open core ranges cover every source byte exactly once.
 * Context ranges, when present, must contain their core and may overlap other contexts.
 * An empty source is represented by exactly one `[0, 0)` core range.
 */
export const checkCoreRanges = (
    byteLength: number,
    ranges: readonly CoreRange[],
): AuditCheck => {
    if (!Number.isSafeInteger(byteLength) || byteLength < 0)
        return failedCheck("ranges", "the source byte length is invalid.");
    if (ranges.length === 0)
        return failedCheck("ranges", "core ranges do not cover the source.");
    const bounds = firstFailedCheck(
        ranges.map((range) => () => rangeBoundsCheck(range, byteLength)),
    );
    if (!bounds.ok) return bounds;
    if (byteLength > 0) return tiledCoverageCheck(byteLength, ranges);
    return ranges.length === 1 && ranges[0]?.start === 0 && ranges[0]?.end === 0
        ? PASSED
        : failedCheck(
              "ranges",
              "an empty source requires one `[0, 0)` core range.",
          );
};

/** Validates core ranges as `checkCoreRanges` does, throwing `AuditIntegrityError` on failure. */
export const validateCoreRanges = (
    byteLength: number,
    ranges: readonly CoreRange[],
): void => assertCheck(checkCoreRanges(byteLength, ranges));
