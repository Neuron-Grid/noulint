import type { ReviewOutcome, ReviewStatus } from "@/src/type/review/outcome.ts";

export type ReviewOutputChannel = "log" | "warn" | "error";

export type ReviewRow = {
    rule: string;
    probability: number;
    status: ReviewStatus;
    channel: ReviewOutputChannel;
};

export type ReviewAnalysis = {
    rows: ReviewRow[];
    outcome: ReviewOutcome;
};
