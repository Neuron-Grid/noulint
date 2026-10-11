import {
    createReviewRequest,
    MeceExecutionError,
    MeceFinalizationError,
} from "@/src/review/client.ts";
import { ProviderUsageError } from "@/src/review/decision.ts";
import {
    evaluateReviewDetails,
    selectDetailTargets,
    validateDetailLimit,
} from "@/src/review/details.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import {
    printReviewDetails,
    printReviewResult,
    printReviewUsageSummary,
} from "@/src/review/result.ts";
import {
    addReviewUsageBreakdowns,
    emptyReviewUsageBreakdown,
    reviewUsageForObservations,
    reviewUsageForResult,
} from "@/src/review/usage.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";
import type { ReviewReportLine } from "@/src/type/review/report.ts";
import type { ReviewRequestOptions } from "@/src/type/review/request.ts";
import type { ReviewUsageBreakdown } from "@/src/type/review/response.ts";
import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

/**
 * Runs the complete baseline and selected detail audit before publishing any
 * normal verdict or certificate. Provider errors never trigger source splitting.
 * The publication callback is invoked once with the complete certificate bundle.
 */
export const runReviewRequest = async (
    { input, details, ...clientOptions }: ReviewRequestOptions,
    onCertificate?: (certificates: readonly MeceCertificate[]) => void,
    beforePublish?: () => void,
) => {
    let usage: ReviewUsageBreakdown = emptyReviewUsageBreakdown();
    let successfulRequests = 0;
    const usageAttempts: SystemOneUsageAttempt[] = [];
    let usageTotalsInvalid = false;
    try {
        if (details !== undefined) validateDetailLimit(details);
        const evaluate = createReviewRequest(clientOptions);
        const certificates: MeceCertificate[] = [];
        const request: typeof evaluate = async (...args) => {
            try {
                const result = await evaluate(...args);
                usageAttempts.push(
                    ...(result.certificate?.usage.attempts ?? []),
                );
                try {
                    usage = addReviewUsageBreakdowns(
                        usage,
                        reviewUsageForResult(result),
                    );
                } catch (error) {
                    usageTotalsInvalid = true;
                    throw error;
                }
                successfulRequests += 1;
                if (result.certificate === undefined)
                    throw new Error(
                        "Completed request has no MECE certificate.",
                    );
                certificates.push(result.certificate);
                return result;
            } catch (error) {
                if (
                    error instanceof MeceExecutionError ||
                    error instanceof MeceFinalizationError
                ) {
                    usageAttempts.push(...error.attempts);
                }
                if (error instanceof ProviderUsageError) {
                    try {
                        usage = addReviewUsageBreakdowns(
                            usage,
                            reviewUsageForObservations(error.usage),
                        );
                    } catch {
                        // Keep the original audit failure and exact attempts, not a partial total.
                        usageTotalsInvalid = true;
                    }
                }
                throw error;
            }
        };
        const buffered: ReviewReportLine[] = [];
        const write = (line: ReviewReportLine) => {
            buffered.push(line);
        };
        const result = await request(input, { partitioned: false });
        const outcome = printReviewResult(result, write);
        if (details !== undefined && details !== 0) {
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
                    (item) =>
                        item.status === "error" ||
                        item.status === "unsupported",
                )
            ) {
                throw new Error(
                    "Detail audit is incomplete; no certificate or normal verdict was published.",
                );
            }
            printReviewDetails(detailResults, selection, write);
        }
        beforePublish?.();
        onCertificate?.(certificates);
        for (const certificate of certificates) {
            const partitionLocal = certificate.partitionPlans.filter(
                ({ evaluationScope }) => evaluationScope === "partition-local",
            );
            const partitionCount = certificate.partitionPlans.reduce(
                (total, { partitions }) => total + partitions.length,
                0,
            );
            // Whole-context audits keep their original one-line summary.
            const partitionSummary =
                partitionLocal.length === 0
                    ? ""
                    : `; partitions=${partitionCount}; requests=${certificate.requests.length}`;
            console.log(
                `Audit integrity: verified; plan=${certificate.planId}; certificate=${certificate.certificateHash}; obligations=${certificate.obligations.length}${partitionSummary}; readiness=${certificate.readiness.status}`,
            );
            if (partitionLocal.length > 0) {
                const localPartitions = partitionLocal.reduce(
                    (total, { partitions }) => total + partitions.length,
                    0,
                );
                const sources = new Set(
                    partitionLocal.flatMap(({ coverage }) =>
                        coverage.map(({ sourceId }) => sourceId),
                    ),
                );
                const dependencies = partitionLocal.flatMap(
                    ({ dependencies: recorded }) => recorded.edges,
                );
                const split = dependencies.filter(
                    ({ colocated }) => !colocated,
                ).length;
                console.log(
                    `Context partitioning: ${localPartitions} partition(s) cover all ${sources.size} source(s) byte-for-byte; each obligation takes its maximum partition result. ${split} of ${dependencies.length} detected module dependencies span partitions and are not evaluated together; the certificate lists them.`,
                );
            }
        }
        for (const line of buffered) console[line.channel](line.message);
        if (successfulRequests > 1) printReviewUsageSummary(usage);
        return outcome;
    } catch (error) {
        const totalRequests =
            usage.evaluation.requests +
            usage.integrity.requests +
            (usage.evaluation.unknownUsageRequests ?? 0) +
            (usage.integrity.unknownUsageRequests ?? 0);
        if (usageTotalsInvalid) {
            console.error(
                "Provider usage totals are invalid; only the attempt ledger is available.",
            );
        } else if (totalRequests > 0) {
            printReviewUsageSummary(usage);
        }
        return {
            status: "ERROR",
            exitCode: 2,
            message: error instanceof Error ? error.message : "Audit failed.",
            ...(error instanceof MeceExecutionError
                ? { auditFailure: error.report }
                : {}),
            ...(usageAttempts.length === 0 ? {} : { usageAttempts }),
        } satisfies ReviewOutcome;
    }
};
