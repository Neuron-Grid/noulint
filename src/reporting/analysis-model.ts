import type { ReviewOutcome } from "@/src/reporting/outcome.ts";
import type { ReviewRow } from "@/src/reporting/row.ts";

export type ReviewAnalysis = {
    rows: ReviewRow[];
    outcome: ReviewOutcome;
};
