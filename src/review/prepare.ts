import { validateDetailLimit } from "@/src/audit/details/limit.ts";
import type { ReviewDetailLimit, ReviewInput } from "@/src/audit/input.ts";
import { evaluateReviewDetails } from "@/src/engine/details.ts";
import { MeceExecutionError } from "@/src/engine/errors.ts";
import type { ReviewRequest } from "@/src/engine/ports/review-request.ts";
import { createReviewRequestRecorder } from "@/src/engine/request-recorder.ts";
import { selectDetailTargets } from "@/src/reporting/detail-selection.ts";
import type { ReviewReportLine } from "@/src/reporting/model.ts";
import type { ReviewOutcome } from "@/src/reporting/outcome.ts";
import {
    buildDetailReport,
    buildReviewReport,
} from "@/src/reporting/report.ts";
import { createReviewRequest } from "@/src/review/client.ts";
import type { ReviewRequestOptions } from "@/src/review/options.ts";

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

/** Executes and records the baseline and detail audit without publishing certificates or output. */
export const prepareReviewRequest = async ({
    input,
    details,
    ...clientOptions
}: ReviewRequestOptions) => {
    const recorder = createReviewRequestRecorder();
    try {
        if (details !== undefined) validateDetailLimit(details);
        const request = recorder.record(createReviewRequest(clientOptions));
        const audit = await runAudit(request, input, details);
        const ledger = recorder.ledger();
        // Usage overflow can precede failed records for later unsent work.
        if (audit.status === "incomplete" && ledger.totals.status === "valid") {
            const failure = recorder
                .records()
                .find((record) => record.kind === "failed");
            if (
                failure?.kind === "failed" &&
                failure.error instanceof MeceExecutionError
            )
                throw failure.error;
        }
        return {
            status: "evaluated" as const,
            audit,
            ledger,
        };
    } catch (error) {
        return { status: "failed" as const, error, ledger: recorder.ledger() };
    }
};
