import type {
    ReviewOutcome,
    ReviewResult,
    ReviewStatus,
    ReviewUsageBreakdown,
    ReviewUsageKind,
    ReviewUsageObservation,
    ReviewUsageTotals,
} from "@/src/type/review.ts";

export type ReviewTypeCompatibility = {
    outcome: ReviewOutcome;
    result: ReviewResult;
    status: ReviewStatus;
    usageBreakdown: ReviewUsageBreakdown;
    usageKind: ReviewUsageKind;
    usageObservation: ReviewUsageObservation;
    usageTotals: ReviewUsageTotals;
};
