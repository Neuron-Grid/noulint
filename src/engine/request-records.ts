import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import type { MeceCertificate } from "@/src/audit/mece.ts";
import { ProviderUsageError } from "@/src/audit/provider-errors.ts";
import type { SystemOneUsageAttempt } from "@/src/audit/system-one/model.ts";
import {
    addReviewUsageBreakdowns,
    emptyReviewUsageBreakdown,
    reviewUsageForObservations,
    reviewUsageForResult,
} from "@/src/audit/usage.ts";
import type { ReviewUsageBreakdown } from "@/src/audit/usage-model.ts";
import {
    MeceExecutionError,
    MeceFinalizationError,
} from "@/src/engine/errors.ts";

/** One completed provider-backed review request: its result or its failure. */
export type ReviewRequestRecord =
    | { kind: "succeeded"; result: ReviewResult }
    | { kind: "failed"; error: unknown };

/** Running usage totals; the first unrepresentable sum makes them invalid for the rest of the run. */
export type ReviewUsageTotalsState =
    | { status: "valid"; usage: ReviewUsageBreakdown }
    | { status: "invalid"; error: unknown };

/** Usage and audit evidence derived from every request of one review run. */
export type ReviewRequestLedger = {
    totals: ReviewUsageTotalsState;
    attempts: readonly SystemOneUsageAttempt[];
    successfulRequests: number;
    certificates: readonly MeceCertificate[];
};

/** The usage a request reports: a result's usage, or a provider failure's observations. */
const usageOf = (record: ReviewRequestRecord): ReviewUsageBreakdown => {
    if (record.kind === "succeeded") return reviewUsageForResult(record.result);
    return record.error instanceof ProviderUsageError
        ? reviewUsageForObservations(record.error.usage)
        : emptyReviewUsageBreakdown();
};

const addRecordUsage = (
    totals: ReviewUsageTotalsState,
    record: ReviewRequestRecord,
): ReviewUsageTotalsState => {
    if (totals.status === "invalid") return totals;
    try {
        return {
            status: "valid",
            usage: addReviewUsageBreakdowns(totals.usage, usageOf(record)),
        };
    } catch (error) {
        return { status: "invalid", error };
    }
};

/** Every provider attempt a request recorded, including those of a failed audit. */
const attemptsOf = (
    record: ReviewRequestRecord,
): readonly SystemOneUsageAttempt[] => {
    if (record.kind === "succeeded")
        return record.result.certificate?.usage.attempts ?? [];
    return record.error instanceof MeceExecutionError ||
        record.error instanceof MeceFinalizationError
        ? record.error.attempts
        : [];
};

/** Derives totals, attempts, and certificates from the records, in request order. */
export const reviewRequestLedger = (
    records: readonly ReviewRequestRecord[],
): ReviewRequestLedger => ({
    totals: records.reduce<ReviewUsageTotalsState>(addRecordUsage, {
        status: "valid",
        usage: emptyReviewUsageBreakdown(),
    }),
    attempts: records.flatMap(attemptsOf),
    successfulRequests: records.filter(({ kind }) => kind === "succeeded")
        .length,
    certificates: records.flatMap((record) =>
        record.kind === "succeeded" && record.result.certificate !== undefined
            ? [record.result.certificate]
            : [],
    ),
});
