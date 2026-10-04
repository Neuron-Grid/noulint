import {
    analyzeReviewResult,
    type ReviewOutputChannel,
    type ReviewRow,
} from "@/src/review/review-analysis.ts";
import type { ReviewOutcome, ReviewResult } from "@/src/type/review.ts";

export type { ReviewOutputChannel } from "@/src/review/review-analysis.ts";

export type ReviewReportLine = {
    channel: ReviewOutputChannel;
    message: string;
};

export type ReviewReport = {
    lines: ReviewReportLine[];
    outcome: ReviewOutcome;
};

export type PartitionCounts = {
    completed: number;
    incomplete: number;
    blocked: number;
};

const formatReviewRow = (row: ReviewRow) => ({
    channel: row.channel,
    message: `${row.status.padEnd(10)}${row.rule}: ${row.probability.toFixed(3)}`,
});

const formatReviewSummary = (result: ReviewResult) => [
    { channel: "log", message: `Model: ${result.model}` },
    {
        channel: "log",
        message: `Tokens: input=${result.usage.input_tokens}, output=${result.usage.output_tokens}`,
    },
] satisfies ReviewReportLine[];

export const buildReviewReport = (result: ReviewResult) => {
    const analysis = analyzeReviewResult(result);

    return {
        lines: [
            ...analysis.rows.map(formatReviewRow),
            ...formatReviewSummary(result),
        ],
        outcome: analysis.outcome,
    } satisfies ReviewReport;
};

export const buildPartitionReport = ({
    completed,
    incomplete,
    blocked,
}: PartitionCounts) => {
    const status = incomplete > 0 ? "ERROR" : blocked > 0 ? "BLOCK" : "PASS";
    const summary = `Partitioned project review: ${status}; ${completed} completed, ${incomplete} incomplete, ${blocked} BLOCK partition(s).`;
    const outcome: ReviewOutcome =
        incomplete > 0
            ? { status: "ERROR", exitCode: 2, message: summary }
            : blocked > 0
              ? { status: "BLOCK", exitCode: 1 }
              : { status: "PASS", exitCode: 0 };

    return {
        lines: [{ channel: "log", message: summary }],
        outcome,
    } satisfies ReviewReport;
};
