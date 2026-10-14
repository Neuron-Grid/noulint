import {
    buildDetailReport,
    buildReviewReport,
    buildReviewUsageLines,
} from "@/src/review/report.ts";
import type {
    ReviewDetailResult,
    ReviewDetailSelection,
} from "@/src/type/review/details.ts";
import type { ReviewOutput, ReviewReport } from "@/src/type/review/report.ts";
import type {
    ReviewResult,
    ReviewUsageBreakdown,
} from "@/src/type/review/result.ts";

export { classify } from "@/src/review/analysis.ts";
export type { ReviewOutcome, ReviewStatus } from "@/src/type/review/outcome.ts";
export type { ReviewOutput } from "@/src/type/review/report.ts";
export type {
    ReviewResult,
    ReviewUsageBreakdown,
    ReviewUsageKind,
    ReviewUsageObservation,
    ReviewUsageTotals,
} from "@/src/type/review/result.ts";

/** The console boundary: writes a report line through the matching console method. */
export const writeToConsole: ReviewOutput = ({ channel, message }) => {
    console[channel](message);
};

const writeLines = (
    lines: readonly ReviewReport["lines"][number][],
    write: ReviewOutput,
) => {
    for (const line of lines) write(line);
};

/** Writes the review report through `write` and returns its outcome. */
export const printReviewResult = (
    result: ReviewResult,
    write: ReviewOutput,
) => {
    const report = buildReviewReport(result);
    writeLines(report.lines, write);
    return report.outcome;
};

/** Writes aggregate provider request and token usage through `write`. */
export const printReviewUsageSummary = (
    usage: ReviewUsageBreakdown,
    write: ReviewOutput,
) => writeLines(buildReviewUsageLines(usage, "overall"), write);

/**
 * Writes selected review details through `write`.
 * @param results Detail results to write, in display order.
 * @param selection The selected targets and counts for the summary line.
 * @param write Output that receives each report line.
 * @example
 * printReviewDetails(results, selection, writeToConsole);
 */
export const printReviewDetails = (
    results: readonly ReviewDetailResult[],
    selection: ReviewDetailSelection,
    write: ReviewOutput,
) => writeLines(buildDetailReport(results, selection), write);
