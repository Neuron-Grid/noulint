import type { ReviewUsageBreakdown } from "@/src/audit/usage-model.ts";
import type { MeceExecutionError } from "@/src/engine/errors.ts";
import type { ReviewRequestLedger } from "@/src/engine/request-records.ts";
import { auditSummaryLines } from "@/src/reporting/audit-summary.ts";
import type { ReviewReportLine } from "@/src/reporting/model.ts";
import type { ReviewOutcome } from "@/src/reporting/outcome.ts";
import { buildReviewUsageLines } from "@/src/reporting/report.ts";

const requestCount = (usage: ReviewUsageBreakdown) =>
    usage.evaluation.requests +
    usage.integrity.requests +
    (usage.evaluation.unknownUsageRequests ?? 0) +
    (usage.integrity.unknownUsageRequests ?? 0);

/** Audit summaries, then the verdict and detail lines, then multi-request usage totals. */
export const completedReportLines = (
    ledger: ReviewRequestLedger,
    auditLines: readonly ReviewReportLine[],
): ReviewReportLine[] => [
    ...ledger.certificates
        .flatMap(auditSummaryLines)
        .map((message) => ({ channel: "log" as const, message })),
    ...auditLines,
    ...(ledger.successfulRequests > 1 && ledger.totals.status === "valid"
        ? buildReviewUsageLines(ledger.totals.usage, "overall")
        : []),
];

/** Usage known at the time of a failure, or a notice that the totals are unrepresentable. */
export const failureReportLines = (
    ledger: ReviewRequestLedger,
): ReviewReportLine[] => {
    if (ledger.totals.status === "invalid")
        return [
            {
                channel: "error",
                message:
                    "Provider usage totals are invalid; only the attempt ledger is available.",
            },
        ];
    return requestCount(ledger.totals.usage) > 0
        ? buildReviewUsageLines(ledger.totals.usage, "overall")
        : [];
};

export const failedOutcome = (
    message: string,
    ledger: ReviewRequestLedger,
    auditFailure?: MeceExecutionError["report"],
): ReviewOutcome => ({
    status: "ERROR",
    exitCode: 2,
    message,
    ...(auditFailure === undefined ? {} : { auditFailure }),
    ...(ledger.attempts.length === 0
        ? {}
        : { usageAttempts: [...ledger.attempts] }),
});
