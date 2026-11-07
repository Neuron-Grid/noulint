import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import type { ReviewJudgment, ReviewStatus } from "@/src/audit/verdict.ts";

export type ReviewDetailScope = {
    index: number;
    input: ReviewInput;
    result: ReviewResult;
    partitioned: boolean;
};

export type ReviewDetailTarget = {
    scope: ReviewDetailScope;
    row: ReviewJudgment;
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

export type ReviewLocalResult = {
    candidate: ReviewLocationCandidate;
    probability: number;
    status: ReviewStatus;
};

export type ReviewDetailResult<
    Target extends ReviewDetailTarget = ReviewDetailTarget,
> = {
    target: Target;
    question: string;
    locations: ReviewLocalResult[];
    status: "located" | "unlocated" | "unsupported" | "error";
    unsupported: boolean;
};
