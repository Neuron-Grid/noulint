import type { MeceCertificate } from "@/src/audit/mece/certificate.ts";
import { MeceExecutionError } from "@/src/engine/errors.ts";
import type { ReviewOutput, ReviewReportLine } from "@/src/reporting/model.ts";
import type { ReviewOutcome } from "@/src/reporting/outcome.ts";
import { writeToConsole } from "@/src/reporting/output.ts";
import {
    completedReportLines,
    failedOutcome,
    failureReportLines,
} from "@/src/reporting/request.ts";
import type { ReviewRequestOptions } from "@/src/review/options.ts";
import { prepareReviewRequest } from "@/src/review/prepare.ts";

const incompleteDetailMessage =
    "Detail audit is incomplete; no certificate or normal verdict was published.";

/**
 * Runs the complete baseline and selected detail audit before publishing any
 * normal verdict or certificate. The final snapshot gate is awaited before
 * certificate publication, and normal output follows successful publication.
 */
export const runReviewRequest = async (
    options: ReviewRequestOptions,
    onCertificate?: (certificates: readonly MeceCertificate[]) => void,
    beforePublish?: () => void | Promise<void>,
    output: ReviewOutput = writeToConsole,
): Promise<ReviewOutcome> => {
    const prepared = await prepareReviewRequest(options);
    const { ledger } = prepared;
    const write = (lines: readonly ReviewReportLine[]) => {
        for (const line of lines) output(line);
    };
    try {
        if (prepared.status === "failed") throw prepared.error;
        const { audit } = prepared;
        if (audit.status === "incomplete") {
            write(failureReportLines(ledger));
            return failedOutcome(incompleteDetailMessage, ledger);
        }
        await beforePublish?.();
        onCertificate?.(ledger.certificates);
        write(completedReportLines(ledger, audit.lines));
        return audit.outcome;
    } catch (error) {
        write(failureReportLines(ledger));
        return failedOutcome(
            error instanceof Error ? error.message : "Audit failed.",
            ledger,
            error instanceof MeceExecutionError ? error.report : undefined,
        );
    }
};
