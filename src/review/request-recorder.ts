import { type Settled, settle } from "@/src/review/async.ts";
import {
    type createReviewRequest,
    MeceFinalizationError,
} from "@/src/review/client.ts";
import { cloneAndFreezeSystemOneValue } from "@/src/review/providers/system-one/foundation.ts";
import {
    type ReviewRequestLedger,
    type ReviewRequestRecord,
    reviewRequestLedger,
} from "@/src/review/request-records.ts";
import type { ReviewResult } from "@/src/type/review/response.ts";

type ReviewRequest = ReturnType<typeof createReviewRequest>;

type RequestDisposition =
    | { kind: "return"; result: ReviewResult }
    | { kind: "throw"; error: unknown };

type RecordedCompletion = {
    record: ReviewRequestRecord;
    disposition: RequestDisposition;
};

const throwDisposition = (error: unknown) => ({
    kind: "throw" as const,
    error,
});

/** Builds the immutable record and caller disposition from one settled request. */
const recordCompletion = (
    settled: Settled<ReviewResult>,
): RecordedCompletion => {
    if (!settled.ok) {
        return {
            record: Object.freeze({ kind: "failed", error: settled.error }),
            disposition: throwDisposition(settled.error),
        };
    }
    try {
        const snapshot = cloneAndFreezeSystemOneValue(settled.value);
        return {
            record: Object.freeze({ kind: "succeeded", result: snapshot }),
            disposition: { kind: "return", result: settled.value },
        };
    } catch {
        const failure = new MeceFinalizationError(
            settled.value.certificate?.usage.attempts ?? [],
        );
        return {
            record: Object.freeze({ kind: "failed", error: failure }),
            disposition: throwDisposition(failure),
        };
    }
};

/** Validates a recorded success against the run ledger before returning it. */
const validateDisposition = (
    disposition: RequestDisposition,
    records: readonly ReviewRequestRecord[],
) => {
    if (disposition.kind === "throw") return disposition;
    const { totals } = reviewRequestLedger(records);
    if (totals.status === "invalid") return throwDisposition(totals.error);
    if (disposition.result.certificate === undefined)
        return throwDisposition(
            new Error("Completed request has no MECE certificate."),
        );
    return disposition;
};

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
            const settled = await settle(() => evaluate(...args));
            const recorded = recordCompletion(settled);
            records = [...records, recorded.record];
            const disposition = validateDisposition(
                recorded.disposition,
                records,
            );
            if (disposition.kind === "throw") throw disposition.error;
            return disposition.result;
        };
    return {
        record,
        records: () => [...records],
        ledger: () => reviewRequestLedger(records),
    };
};
