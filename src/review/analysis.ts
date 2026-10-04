import type { ReviewOutcome, ReviewStatus } from "@/src/type/review/outcome.ts";
import type { ReviewResult } from "@/src/type/review/result.ts";
import type {
    ReviewAnalysis,
    ReviewOutputChannel,
    ReviewRow,
} from "@/src/type/review/analysis.ts";

export type {
    ReviewAnalysis,
    ReviewOutputChannel,
    ReviewRow,
} from "@/src/type/review/analysis.ts";

type ReviewClassification = {
    status: ReviewStatus;
    channel: ReviewOutputChannel;
    blocksReview: boolean;
    matches: (probability: number) => boolean;
};

type ClassifiedReviewRow = {
    row: ReviewRow;
    blocksReview: boolean;
};

const PASS_MAX = 0.3;
const WARN_THRESHOLD = 0.7;
const BLOCK_THRESHOLD = 0.9;

const UNCERTAIN_CLASSIFICATION: ReviewClassification = {
    status: "UNCERTAIN",
    channel: "warn",
    blocksReview: false,
    matches: () => true,
};

const REVIEW_CLASSIFICATIONS = [
    {
        status: "BLOCK",
        channel: "error",
        blocksReview: true,
        matches: (probability: number) => probability >= BLOCK_THRESHOLD,
    },
    {
        status: "WARN",
        channel: "warn",
        blocksReview: false,
        matches: (probability: number) => probability >= WARN_THRESHOLD,
    },
    {
        status: "PASS",
        channel: "log",
        blocksReview: false,
        matches: (probability: number) => probability <= PASS_MAX,
    },
    UNCERTAIN_CLASSIFICATION,
] satisfies readonly ReviewClassification[];

const classificationFor = (probability: number): ReviewClassification =>
    REVIEW_CLASSIFICATIONS.find((classification) =>
        classification.matches(probability),
    ) ?? UNCERTAIN_CLASSIFICATION;

export const classify = (probability: number): ReviewStatus =>
    classificationFor(probability).status;

const buildClassifiedRows = (result: ReviewResult): ClassifiedReviewRow[] =>
    Object.entries(result.answers)
        .map(([rule, answer]) => {
            const classification = classificationFor(answer.noul);

            return {
                row: {
                    rule,
                    probability: answer.noul,
                    status: classification.status,
                    channel: classification.channel,
                },
                blocksReview: classification.blocksReview,
            };
        })
        .sort(
            (left, right) =>
                right.row.probability - left.row.probability,
        );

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
