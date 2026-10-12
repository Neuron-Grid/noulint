import {
    type createReviewRequest,
    MeceExecutionError,
    MeceFinalizationError,
} from "@/src/review/client.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import { ProviderUsageError } from "@/src/review/provider-errors.ts";
import {
    addReviewUsageBreakdowns,
    emptyReviewUsageBreakdown,
    reviewUsageForObservations,
    reviewUsageForResult,
} from "@/src/review/usage.ts";
import type {
    ReviewResult,
    ReviewUsageBreakdown,
} from "@/src/type/review/response.ts";
import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

type ReviewRequest = ReturnType<typeof createReviewRequest>;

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

/** Records the completions of the requests it wraps; the record log itself is never shared. */
export type ReviewRequestRecorder = {
    /**
     * Wraps a review request so every completion is recorded. A failure is
     * rethrown unchanged; a success fails closed when the run's usage totals are
     * no longer representable or the result has no MECE certificate.
     */
    record: (evaluate: ReviewRequest) => ReviewRequest;
    /** The records so far, in completion order. */
    records: () => readonly ReviewRequestRecord[];
    /** The ledger derived from the records so far. */
    ledger: () => ReviewRequestLedger;
};

/** Creates the recorder for one review run, starting with no records. */
export const createReviewRequestRecorder = (): ReviewRequestRecorder => {
    let records: readonly ReviewRequestRecord[] = [];
    const record =
        (evaluate: ReviewRequest): ReviewRequest =>
        async (...args) => {
            const completed = await evaluate(...args).then(
                (result): ReviewRequestRecord => ({
                    kind: "succeeded",
                    result,
                }),
                (error: unknown): ReviewRequestRecord => ({
                    kind: "failed",
                    error,
                }),
            );
            records = [...records, completed];
            if (completed.kind === "failed") throw completed.error;
            const { totals } = reviewRequestLedger(records);
            if (totals.status === "invalid") throw totals.error;
            if (completed.result.certificate === undefined)
                throw new Error("Completed request has no MECE certificate.");
            return completed.result;
        };
    return {
        record,
        records: () => records,
        ledger: () => reviewRequestLedger(records),
    };
};
