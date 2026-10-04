import type { ReviewRow } from "@/src/review/review-analysis.ts";
import type { ReviewResult, ReviewStatus } from "@/src/type/review-result.ts";
import type { ReviewInput } from "@/src/type/review-source.ts";

export type ReviewDetailScope = {
    index: number;
    input: ReviewInput;
    result: ReviewResult;
    partitioned: boolean;
};

export type ReviewDetailTarget = {
    scope: ReviewDetailScope;
    row: ReviewRow;
};

export type ReviewDetailSelection = {
    targets: ReviewDetailTarget[];
    eligible: number;
    omitted: number;
};

export type ReviewLocation = {
    path: string;
    side: "project" | "old" | "new";
    startLine: number;
    endLine: number;
};

export type ReviewLocationCandidate = {
    id: string;
    locations: ReviewLocation[];
    content: string;
};

export type ReviewLocationCoverage = {
    candidates: ReviewLocationCandidate[];
    unsupported: boolean;
};

export type ReviewLocalResult = {
    candidate: ReviewLocationCandidate;
    probability: number;
    status: ReviewStatus;
};

export type ReviewDetailResult = {
    target: ReviewDetailTarget;
    question: string;
    locations: ReviewLocalResult[];
    status: "located" | "unlocated" | "unsupported" | "error";
    unsupported: boolean;
};
