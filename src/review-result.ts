import {
    buildReviewReport,
    type ReviewReportLine,
} from "./review-report.ts";
import type { ReviewOutcome, ReviewResult } from "./type/review.ts";

export { classify } from "./review-analysis.ts";
export type {
    ReviewOutcome,
    ReviewResult,
    ReviewStatus,
} from "./type/review.ts";

export type ReviewOutput = (line: ReviewReportLine) => void;

const writeToConsole: ReviewOutput = ({ channel, message }) => {
    console[channel](message);
};

export const printReviewResult = (
    result: ReviewResult,
    write: ReviewOutput = writeToConsole,
): ReviewOutcome => {
    const report = buildReviewReport(result);

    for (const line of report.lines) {
        write(line);
    }

    return report.outcome;
};
