import { expect, test } from "bun:test";

import type { createReviewRequest } from "@/src/review/client.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import { ProviderUsageError } from "@/src/review/provider-errors.ts";
import {
    createReviewRequestRecorder,
    type ReviewRequestRecord,
    reviewRequestLedger,
} from "@/src/review/request-ledger.ts";
import type { ReviewResult } from "@/src/type/review/response.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

type ReviewRequest = ReturnType<typeof createReviewRequest>;

const attempt = (httpStatus: number): SystemOneUsageAttempt => ({
    phase: "evaluation",
    attempt: 1,
    retry: false,
    outcome: httpStatus === 200 ? "succeeded" : "failed",
    httpStatus,
    usage: { unit: "tokens", input: 4, output: 1 },
});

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
    certificate: { usage: { attempts } } as unknown as MeceCertificate,
});

const input = {} as ReviewInput;

test("the ledger derives totals, attempts, and certificates in request order", () => {
    const first = resultWith([attempt(200)]);
    const second = resultWith([attempt(429), attempt(200)]);
    const records: ReviewRequestRecord[] = [
        { kind: "succeeded", result: first },
        { kind: "failed", error: new Error("not a provider error") },
        { kind: "succeeded", result: second },
    ];

    const ledger = reviewRequestLedger(records);

    expect(ledger.successfulRequests).toBe(2);
    expect(ledger.attempts).toEqual([attempt(200), attempt(429), attempt(200)]);
    expect(ledger.certificates).toEqual([
        first.certificate as MeceCertificate,
        second.certificate as MeceCertificate,
    ]);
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
            result: resultWith([], Number.MAX_SAFE_INTEGER),
        },
        { kind: "succeeded", result: resultWith([], 1) },
        { kind: "succeeded", result: resultWith([], 1) },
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
    const request = recorder.record((async () => {
        throw failure;
    }) as ReviewRequest);

    await expect(request(input, { partitioned: false })).rejects.toBe(failure);
    expect(recorder.records()).toEqual([{ kind: "failed", error: failure }]);
    expect(recorder.ledger().successfulRequests).toBe(0);
});

test("the recording request fails closed without a certificate or with invalid totals", async () => {
    const { certificate: _certificate, ...withoutCertificate } = resultWith([]);
    const missing = createReviewRequestRecorder();
    await expect(
        missing.record((async () => withoutCertificate) as ReviewRequest)(
            input,
            { partitioned: false },
        ),
    ).rejects.toThrow("Completed request has no MECE certificate.");
    expect(missing.ledger().successfulRequests).toBe(1);

    const overflow = createReviewRequestRecorder();
    await overflow.record((async () =>
        resultWith([], Number.MAX_SAFE_INTEGER)) as ReviewRequest)(input, {
        partitioned: false,
    });
    await expect(
        overflow.record((async () => resultWith([], 1)) as ReviewRequest)(
            input,
            { partitioned: false },
        ),
    ).rejects.toThrow("Review usage totals exceed the safe integer range.");
    expect(overflow.records()).toHaveLength(2);
});
