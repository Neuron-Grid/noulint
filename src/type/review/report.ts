import type { ReviewOutputChannel } from "@/src/type/review/analysis.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";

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

export type ReviewOutput = (line: ReviewReportLine) => void;
