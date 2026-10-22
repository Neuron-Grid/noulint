import type { ReviewOutcome } from "@/src/reporting/outcome.ts";
import type { ReviewOutputChannel } from "@/src/reporting/row.ts";

export type ReviewReportLine = {
    channel: ReviewOutputChannel;
    message: string;
};

export type ReviewReport = {
    lines: ReviewReportLine[];
    outcome: ReviewOutcome;
};

export type ReviewOutput = (line: ReviewReportLine) => void;
