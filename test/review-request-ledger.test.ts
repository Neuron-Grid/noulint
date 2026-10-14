import { expect, test } from "bun:test";

import {
    type createReviewRequest,
    MeceFinalizationError,
} from "@/src/review/client.ts";
import {
    createMeceCertificate,
    createMeceEvaluation,
    createMecePlan,
} from "@/src/review/mece.ts";
import { ProviderUsageError } from "@/src/review/provider-errors.ts";
import { createReviewRequestRecorder as createLedgerRecorder } from "@/src/review/request-ledger.ts";
import { createReviewRequestRecorder } from "@/src/review/request-recorder.ts";
import {
    type ReviewRequestRecord,
    reviewRequestLedger,
} from "@/src/review/request-records.ts";
import type { ReviewResult } from "@/src/type/review/response.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";
import {
    binding,
    createInput,
    createResult,
    customOptions,
    firstRequest,
} from "@/test/mece-test-helpers.ts";

type ReviewRequest = ReturnType<typeof createReviewRequest>;

test("request-ledger retains the recorder deep exports", () => {
    expect(createLedgerRecorder).toBe(createReviewRequestRecorder);
});

const attempt = (httpStatus: number, number = 1): SystemOneUsageAttempt => ({
    phase: "evaluation",
    attempt: number,
    retry: number > 1,
    outcome: httpStatus === 200 ? "succeeded" : "failed",
    httpStatus,
    usage: { unit: "tokens", input: 4, output: 1 },
});

const certificateWith = (attempts: readonly SystemOneUsageAttempt[]) => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const plannedRequest = firstRequest(plan);
    const evaluation = createMeceEvaluation(plan, plannedRequest, {
        ...createResult(plan, plannedRequest),
        usage: attempts,
    });
    return createMeceCertificate(plan, evaluation);
};

/** A result whose certificate carries only the attempt ledger the ledger reads. */
const resultWith = (
    attempts: readonly SystemOneUsageAttempt[],
    inputTokens = 4,
): ReviewResult => ({
    answers: {},
    model: "clef",
    usage: { input_tokens: inputTokens, output_tokens: 1 },
    usageBreakdown: {
        evaluation: {
            requests: 1,
            input_tokens: inputTokens,
            output_tokens: 1,
        },
        integrity: { requests: 0, input_tokens: 0, output_tokens: 0 },
    },
    certificate: certificateWith(attempts),
});

const input: ReviewInput = createInput();

const requestReturning =
    (result: ReviewResult): ReviewRequest =>
    async () =>
        result;

const requestRejecting =
    (error: unknown): ReviewRequest =>
    async () => {
        throw error;
    };

const requestThrowingSynchronously =
    (error: unknown): ReviewRequest =>
    () => {
        throw error;
    };

test("the ledger derives totals, attempts, and certificates in request order", () => {
    const first = resultWith([attempt(200)]);
    const second = resultWith([attempt(429), attempt(200, 2)]);
    const records: ReviewRequestRecord[] = [
        { kind: "succeeded", result: first },
        { kind: "failed", error: new Error("not a provider error") },
        { kind: "succeeded", result: second },
    ];

    const ledger = reviewRequestLedger(records);
    const firstCertificate = first.certificate;
    const secondCertificate = second.certificate;
    if (firstCertificate === undefined || secondCertificate === undefined)
        throw new Error("Expected both review results to have certificates.");

    expect(ledger.successfulRequests).toBe(2);
    expect(ledger.attempts).toEqual([
        attempt(200),
        attempt(429),
        attempt(200, 2),
    ]);
    expect(ledger.certificates).toEqual([firstCertificate, secondCertificate]);
    expect(ledger.totals).toEqual({
        status: "valid",
        usage: {
            evaluation: { requests: 2, input_tokens: 8, output_tokens: 2 },
            integrity: { requests: 0, input_tokens: 0, output_tokens: 0 },
        },
    });
});

test("an unrepresentable usage total stays invalid for the rest of the run", () => {
    const records: ReviewRequestRecord[] = [
        {
            kind: "succeeded",
            result: resultWith([attempt(200)], Number.MAX_SAFE_INTEGER),
        },
        { kind: "succeeded", result: resultWith([attempt(200)], 1) },
        { kind: "succeeded", result: resultWith([attempt(200)], 1) },
    ];

    expect(reviewRequestLedger(records).totals.status).toBe("invalid");
    expect(reviewRequestLedger(records.slice(0, 1)).totals.status).toBe(
        "valid",
    );
});

test("provider failures contribute their observed usage", () => {
    const ledger = reviewRequestLedger([
        {
            kind: "failed",
            error: new ProviderUsageError("rejected", [
                { stage: "attempt-1", kind: "integrity", status: 429 },
            ]),
        },
    ]);

    expect(ledger.totals.status).toBe("valid");
    expect(ledger.successfulRequests).toBe(0);
    expect(ledger.attempts).toEqual([]);
});

test("the recording request rethrows failures unchanged after recording them", async () => {
    const failure = new Error("provider failed");
    const recorder = createReviewRequestRecorder();
    const request = recorder.record(requestRejecting(failure));

    await expect(request(input, { partitioned: false })).rejects.toBe(failure);
    expect(recorder.records()).toEqual([{ kind: "failed", error: failure }]);
    expect(recorder.ledger().successfulRequests).toBe(0);
});

test("the recording request records a synchronous throw without changing its identity", async () => {
    const failure = new Error("request failed before returning a promise");
    const recorder = createReviewRequestRecorder();
    const request = recorder.record(requestThrowingSynchronously(failure));

    await expect(request(input, { partitioned: false })).rejects.toBe(failure);
    expect(recorder.records()).toEqual([{ kind: "failed", error: failure }]);
});

test("mutating a returned record list cannot change later records or ledger", async () => {
    const recorder = createReviewRequestRecorder();
    const request = recorder.record(
        requestReturning(resultWith([attempt(200)])),
    );

    await request(input, { partitioned: false });
    const returnedRecords = recorder.records();
    Reflect.set(returnedRecords, "length", 0);

    expect(recorder.records()).toHaveLength(1);
    expect(recorder.ledger().successfulRequests).toBe(1);

    await request(input, { partitioned: false });

    expect(recorder.records()).toHaveLength(2);
    expect(recorder.ledger().successfulRequests).toBe(2);
});

test("recorded successes are frozen snapshots while requests return the original result", async () => {
    const result = resultWith([attempt(200)]);
    const recorder = createReviewRequestRecorder();
    const request = recorder.record(requestReturning(result));

    expect(await request(input, { partitioned: false })).toBe(result);

    const record = recorder.records()[0];
    if (record?.kind !== "succeeded")
        throw new Error("Expected a successful request record.");
    const recordedUsage = record.result.usageBreakdown;
    const originalUsage = result.usageBreakdown;
    if (recordedUsage === undefined || originalUsage === undefined)
        throw new Error("Expected usage breakdowns on both results.");

    expect(record.result).not.toBe(result);
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.result)).toBe(true);
    expect(Reflect.set(record, "kind", "failed")).toBe(false);
    expect(Reflect.set(recordedUsage.evaluation, "input_tokens", 99)).toBe(
        false,
    );

    originalUsage.evaluation.input_tokens = 99;
    result.usage.input_tokens = 99;

    expect(recorder.ledger().successfulRequests).toBe(1);
    expect(recorder.ledger().totals).toEqual({
        status: "valid",
        usage: {
            evaluation: { requests: 1, input_tokens: 4, output_tokens: 1 },
            integrity: { requests: 0, input_tokens: 0, output_tokens: 0 },
        },
    });
});

test("a result that cannot be snapshotted records finalization failure and usage", async () => {
    const attempts = [attempt(200)];
    const result = resultWith(attempts);
    Object.defineProperty(result, "nonCloneable", {
        enumerable: true,
        value: () => undefined,
    });
    const recorder = createReviewRequestRecorder();
    const request = recorder.record(requestReturning(result));
    const failure = await request(input, { partitioned: false }).then(
        () => undefined,
        (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(MeceFinalizationError);
    const record = recorder.records()[0];
    if (record?.kind !== "failed")
        throw new Error("Expected a failed request record.");
    expect(record.error).toBe(failure);
    expect(record.error).toBeInstanceOf(MeceFinalizationError);
    if (!(record.error instanceof MeceFinalizationError))
        throw new Error("Expected a finalization error record.");
    expect(Reflect.set(record.error, "attempts", [])).toBe(false);
    expect(record.error.attempts).toEqual(attempts);
    expect(recorder.ledger().successfulRequests).toBe(0);
    expect(recorder.ledger().attempts).toEqual(attempts);
    expect(recorder.ledger().totals).toEqual({
        status: "valid",
        usage: {
            evaluation: { requests: 1, input_tokens: 4, output_tokens: 1 },
            integrity: { requests: 0, input_tokens: 0, output_tokens: 0 },
        },
    });
});

test("the recording request fails closed without a certificate or with invalid totals", async () => {
    const withoutCertificate = resultWith([attempt(200)]);
    Reflect.deleteProperty(withoutCertificate, "certificate");
    const missing = createReviewRequestRecorder();
    await expect(
        missing.record(requestReturning(withoutCertificate))(input, {
            partitioned: false,
        }),
    ).rejects.toThrow("Completed request has no MECE certificate.");
    expect(missing.ledger().successfulRequests).toBe(1);

    const overflow = createReviewRequestRecorder();
    await overflow.record(
        requestReturning(resultWith([attempt(200)], Number.MAX_SAFE_INTEGER)),
    )(input, { partitioned: false });
    await expect(
        overflow.record(requestReturning(resultWith([attempt(200)], 1)))(
            input,
            { partitioned: false },
        ),
    ).rejects.toThrow("Review usage totals exceed the safe integer range.");
    expect(overflow.records()).toHaveLength(2);
});
