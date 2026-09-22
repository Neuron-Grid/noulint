import {
    analyzeReviewResult,
    type ReviewOutputChannel,
    type ReviewRow,
} from "./review-analysis.ts";
import type { ReviewOutcome, ReviewResult } from "./type/review.ts";

export type { ReviewOutputChannel } from "./review-analysis.ts";

export type ReviewReportLine = {
    channel: ReviewOutputChannel;
    message: string;
};

export type ReviewReport = {
    lines: ReviewReportLine[];
    outcome: ReviewOutcome;
};

const formatReviewRow = (row: ReviewRow): ReviewReportLine => ({
    channel: row.channel,
    message: `${row.status.padEnd(10)}${row.rule}: ${row.probability.toFixed(3)}`,
});

const formatReviewSummary = (result: ReviewResult): ReviewReportLine[] => [
    { channel: "log", message: `Model: ${result.model}` },
    {
        channel: "log",
        message: `Tokens: input=${result.usage.input_tokens}, output=${result.usage.output_tokens}`,
    },
];

export const buildReviewReport = (result: ReviewResult): ReviewReport => {
    const analysis = analyzeReviewResult(result);

    return {
        lines: [
            ...analysis.rows.map(formatReviewRow),
            ...formatReviewSummary(result),
        ],
        outcome: analysis.outcome,
    };
};
