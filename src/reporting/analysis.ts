import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import { classificationFor, type ReviewStatus } from "@/src/audit/verdict.ts";
import type { ReviewAnalysis } from "@/src/reporting/analysis-model.ts";
import type { ReviewOutcome } from "@/src/reporting/outcome.ts";
import type { ReviewRow } from "@/src/reporting/row.ts";

export type { ReviewAnalysis } from "@/src/reporting/analysis-model.ts";
export type { ReviewOutputChannel, ReviewRow } from "@/src/reporting/row.ts";

type ClassifiedReviewRow = {
    row: ReviewRow;
    blocksReview: boolean;
};

const buildClassifiedRows = (result: ReviewResult): ClassifiedReviewRow[] =>
    Object.entries(result.answers)
        .map(([rule, answer]) => {
            const classification = classificationFor(answer.noul);

            return {
                row: {
                    rule,
                    probability: answer.noul,
                    status: classification.status,
                    channel: channelFor(classification.status),
                },
                blocksReview: classification.blocksReview,
            };
        })
        .sort((left, right) => right.row.probability - left.row.probability);

const buildReviewOutcome = (
    rows: readonly ClassifiedReviewRow[],
): ReviewOutcome =>
    rows.some((row) => row.blocksReview)
        ? { status: "BLOCK", exitCode: 1 }
        : { status: "PASS", exitCode: 0 };

export const analyzeReviewResult = (result: ReviewResult): ReviewAnalysis => {
    const classifiedRows = buildClassifiedRows(result);

    return {
        rows: classifiedRows.map(({ row }) => row),
        outcome: buildReviewOutcome(classifiedRows),
    };
};

export { classify } from "@/src/audit/verdict.ts";

export const channelFor = (status: ReviewStatus) =>
    status === "BLOCK"
        ? ("error" as const)
        : status === "PASS"
          ? ("log" as const)
          : ("warn" as const);
