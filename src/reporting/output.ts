import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import type {
    ReviewDetailResult,
    ReviewDetailSelection,
} from "@/src/reporting/detail-model.ts";
import type { ReviewOutput, ReviewReport } from "@/src/reporting/model.ts";
import {
    buildDetailReport,
    buildReviewReport,
} from "@/src/reporting/report.ts";

export type { ReviewResult } from "@/src/audit/evaluation-result.ts";
export type {
    ReviewUsageBreakdown,
    ReviewUsageKind,
    ReviewUsageObservation,
    ReviewUsageTotals,
} from "@/src/audit/usage-model.ts";
export type { ReviewStatus } from "@/src/audit/verdict.ts";
export { classify } from "@/src/reporting/analysis.ts";
export type { ReviewOutput } from "@/src/reporting/model.ts";
export type { ReviewOutcome } from "@/src/reporting/outcome.ts";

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
