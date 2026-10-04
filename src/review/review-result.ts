import {
    buildPartitionReport,
    buildReviewReport,
    type PartitionCounts,
    type ReviewReport,
    type ReviewReportLine,
} from "@/src/review/review-report.ts";
import type { ReviewResult } from "@/src/type/review.ts";

export { classify } from "@/src/review/review-analysis.ts";
export type {
    ReviewOutcome,
    ReviewResult,
    ReviewStatus,
} from "@/src/type/review.ts";

export type ReviewOutput = (line: ReviewReportLine) => void;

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
