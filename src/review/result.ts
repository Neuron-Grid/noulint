import {
    buildDetailReport,
    buildPartitionReport,
    buildReviewReport,
    buildReviewUsageLines,
} from "@/src/review/report.ts";
import type {
    ReviewDetailResult,
    ReviewDetailSelection,
} from "@/src/type/review/details.ts";
import type {
    PartitionCounts,
    ReviewOutput,
    ReviewReport,
} from "@/src/type/review/report.ts";
import type {
    ReviewResult,
    ReviewUsageBreakdown,
} from "@/src/type/review/result.ts";

export { classify } from "@/src/review/analysis.ts";
export type { ReviewOutcome, ReviewStatus } from "@/src/type/review/outcome.ts";
export type {
    ReviewResult,
    ReviewUsageBreakdown,
    ReviewUsageKind,
    ReviewUsageObservation,
    ReviewUsageTotals,
} from "@/src/type/review/result.ts";
export type { ReviewOutput } from "@/src/type/review/report.ts";

const writeToConsole: ReviewOutput = ({ channel, message }) => {
    console[channel](message);
};

const printReport = (report: ReviewReport, write: ReviewOutput) => {
    for (const line of report.lines) {
        write(line);
    }
    return report.outcome;
};

export const printReviewResult = (
    result: ReviewResult,
    write: ReviewOutput = writeToConsole,
) => printReport(buildReviewReport(result), write);

/** Writes aggregate provider request and token usage through the selected output. */
export const printReviewUsageSummary = (
    usage: ReviewUsageBreakdown,
    write: ReviewOutput = writeToConsole,
) => {
    for (const line of buildReviewUsageLines(usage, "overall")) {
        write(line);
    }
};

export const printPartitionSummary = (
    counts: PartitionCounts,
    write: ReviewOutput = writeToConsole,
) => printReport(buildPartitionReport(counts), write);

export const printPartitionScope = (
    paths: readonly string[],
    write: ReviewOutput = writeToConsole,
) => {
    write({
        channel: "log",
        message: `Project partition (${paths.length} file(s)):`,
    });
    for (const path of paths) {
        write({ channel: "log", message: `  ${JSON.stringify(path)}` });
    }
};

/**
 * Writes selected review details through the supplied output or matching console method.
 * @param results Detail results to write, in display order.
 * @param selection The selected targets and counts for the summary line.
 * @param write Optional output callback, defaulting to the console.
 * @example
 * printReviewDetails(results, selection);
 */
export const printReviewDetails = (
    results: readonly ReviewDetailResult[],
    selection: ReviewDetailSelection,
    write: ReviewOutput = writeToConsole,
) => {
    const lines = buildDetailReport(results, selection);
    for (const line of lines) {
        write(line);
    }
};
