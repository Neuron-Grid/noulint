import { auditSummaryLines } from "@/src/review/audit-summary.ts";
import {
    createReviewRequest,
    MeceExecutionError,
} from "@/src/review/client.ts";
import {
    evaluateReviewDetails,
    selectDetailTargets,
    validateDetailLimit,
} from "@/src/review/details.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import {
    buildDetailReport,
    buildReviewReport,
    buildReviewUsageLines,
} from "@/src/review/report.ts";
import { createReviewRequestRecorder } from "@/src/review/request-recorder.ts";
import type { ReviewRequestLedger } from "@/src/review/request-records.ts";
import { writeToConsole } from "@/src/review/result.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";
import type {
    ReviewOutput,
    ReviewReportLine,
} from "@/src/type/review/report.ts";
import type { ReviewRequestOptions } from "@/src/type/review/request.ts";
import type { ReviewUsageBreakdown } from "@/src/type/review/response.ts";
import type {
    ReviewDetailLimit,
    ReviewInput,
} from "@/src/type/review/source.ts";

type ReviewRequest = ReturnType<typeof createReviewRequest>;
type ReviewResult = Awaited<ReturnType<ReviewRequest>>;

type DetailReportResult =
    | { status: "complete"; lines: ReviewReportLine[] }
    | { status: "incomplete" };

type AuditRunResult =
    | {
          status: "complete";
          outcome: ReviewOutcome;
          lines: ReviewReportLine[];
      }
    | { status: "incomplete" };

const incompleteDetailMessage =
    "Detail audit is incomplete; no certificate or normal verdict was published.";

/** Selected detail lines; any error or unsupported detail fails the audit. */
const detailReportLines = async (
    request: ReviewRequest,
    input: ReviewInput,
    result: ReviewResult,
    details: ReviewDetailLimit,
): Promise<DetailReportResult> => {
    const selection = selectDetailTargets(
        [{ index: 1, input, result, partitioned: false }],
        details,
    );
    const detailResults = await evaluateReviewDetails(
        selection.targets,
        request,
        undefined,
        true,
    );
    if (
        detailResults.some(
            (item) => item.status === "error" || item.status === "unsupported",
        )
    ) {
        return { status: "incomplete" };
    }
    return {
        status: "complete",
        lines: buildDetailReport(detailResults, selection),
    };
};

/** Runs the baseline audit and any selected details; returns the verdict and its report lines unwritten. */
const runAudit = async (
    request: ReviewRequest,
    input: ReviewInput,
    details: ReviewDetailLimit | undefined,
): Promise<AuditRunResult> => {
    const result = await request(input, { partitioned: false });
    const report = buildReviewReport(result);
    const detailResult =
        details === undefined || details === 0
            ? { status: "complete" as const, lines: [] }
            : await detailReportLines(request, input, result, details);
    if (detailResult.status === "incomplete") return { status: "incomplete" };
    return {
        status: "complete",
        outcome: report.outcome,
        lines: [...report.lines, ...detailResult.lines],
    };
};

const requestCount = (usage: ReviewUsageBreakdown) =>
    usage.evaluation.requests +
    usage.integrity.requests +
    (usage.evaluation.unknownUsageRequests ?? 0) +
    (usage.integrity.unknownUsageRequests ?? 0);

/** Audit summaries, then the verdict and detail lines, then multi-request usage totals. */
const completedReportLines = (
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
const failureReportLines = (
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

const failedOutcome = (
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

/**
 * Runs the complete baseline and selected detail audit before publishing any
 * normal verdict or certificate. Provider errors never trigger source splitting.
 * The publication callback is invoked once with the complete certificate bundle.
 * Every report line, including audit and usage summaries, goes through `output`.
 */
export const runReviewRequest = async (
    { input, details, ...clientOptions }: ReviewRequestOptions,
    onCertificate?: (certificates: readonly MeceCertificate[]) => void,
    beforePublish?: () => void | Promise<void>,
    output: ReviewOutput = writeToConsole,
): Promise<ReviewOutcome> => {
    const recorder = createReviewRequestRecorder();
    const write = (lines: readonly ReviewReportLine[]) => {
        for (const line of lines) output(line);
    };
    try {
        if (details !== undefined) validateDetailLimit(details);
        const request = recorder.record(createReviewRequest(clientOptions));
        const audit = await runAudit(request, input, details);
        const ledger = recorder.ledger();
        if (audit.status === "incomplete") {
            write(failureReportLines(ledger));
            return failedOutcome(incompleteDetailMessage, ledger);
        }
        await beforePublish?.();
        onCertificate?.(ledger.certificates);
        write(completedReportLines(ledger, audit.lines));
        return audit.outcome;
    } catch (error) {
        const ledger = recorder.ledger();
        write(failureReportLines(ledger));
        return failedOutcome(
            error instanceof Error ? error.message : "Audit failed.",
            ledger,
            error instanceof MeceExecutionError ? error.report : undefined,
        );
    }
};
