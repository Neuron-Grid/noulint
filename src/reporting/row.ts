import type { ReviewJudgment } from "@/src/audit/verdict.ts";

export type ReviewOutputChannel = "log" | "warn" | "error";

export type ReviewRow = ReviewJudgment & {
    channel: ReviewOutputChannel;
};
