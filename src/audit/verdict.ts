export type ReviewStatus = "PASS" | "UNCERTAIN" | "WARN" | "BLOCK";

export type ReviewJudgment = {
    rule: string;
    probability: number;
    status: ReviewStatus;
};

type ReviewClassification = {
    status: ReviewStatus;
    blocksReview: boolean;
    matches: (probability: number) => boolean;
};

const PASS_MAX = 0.3;
const WARN_THRESHOLD = 0.7;
const BLOCK_THRESHOLD = 0.9;

const UNCERTAIN_CLASSIFICATION: ReviewClassification = {
    status: "UNCERTAIN",
    blocksReview: false,
    matches: () => true,
};

const REVIEW_CLASSIFICATIONS = [
    {
        status: "BLOCK",
        blocksReview: true,
        matches: (probability: number) => probability >= BLOCK_THRESHOLD,
    },
    {
        status: "WARN",
        blocksReview: false,
        matches: (probability: number) => probability >= WARN_THRESHOLD,
    },
    {
        status: "PASS",
        blocksReview: false,
        matches: (probability: number) => probability <= PASS_MAX,
    },
    UNCERTAIN_CLASSIFICATION,
] satisfies readonly ReviewClassification[];

export const classificationFor = (probability: number) =>
    REVIEW_CLASSIFICATIONS.find((classification) =>
        classification.matches(probability),
    ) ?? UNCERTAIN_CLASSIFICATION;

export const classify = (probability: number): ReviewStatus =>
    classificationFor(probability).status;
