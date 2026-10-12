import { expect, test } from "bun:test";

import { InputLimitError, ProviderUsageError } from "@/src/review/decision.ts";
import { createTypeSafeEvaluator } from "@/src/review/providers/typesafe.ts";
import type { DecisionInput } from "@/src/type/review/request.ts";
import type { ReviewUsageObservation } from "@/src/type/review/response.ts";

const input: DecisionInput = {
    state: "The sky is blue.",
    questions: {
        "rule:c1": { type: "noul", instructions: "Is the sky green?" },
        "rule.c1": { type: "noul", instructions: "Is the sky blue?" },
    },
};

// Synthetic wire fixture based on the published API schema, not a live capture.
const payload = {
    model: "jev-1.13.0",
    answers: {
        "rule.c1": { type: "noul", noul: 1 },
        "rule:c1": { type: "noul", noul: 0.25 },
    },
    usage: { input_tokens: 12, output_tokens: 3 },
};

const singleResponseUsage = (input_tokens: number, output_tokens: number) => ({
    evaluation: { requests: 1, input_tokens, output_tokens },
    integrity: { requests: 0, input_tokens: 0, output_tokens: 0 },
});

const expectProviderUsageError = (
    error: unknown,
    usage: readonly ReviewUsageObservation[],
) => {
    expect(error).toBeInstanceOf(ProviderUsageError);
    expect(
        error instanceof ProviderUsageError ? error.usage : undefined,
    ).toEqual(usage);
};

for (const apiUrl of [undefined, "https://proxy.example/review/"]) {
    test(`TypeSafe validates and normalizes a complete HTTP response (${apiUrl ?? "default"})`, async () => {
        const requests: Array<{ url: string; init: RequestInit | undefined }> =
            [];
        const evaluate = createTypeSafeEvaluator({
            apiKey: "fixture-key",
            ...(apiUrl === undefined ? {} : { apiUrl }),
            fetch: async (url, init) => {
                requests.push({ url, init });
                return Response.json(payload);
            },
        });

        expect(await evaluate(input)).toEqual({
            model: "jev-1.13.0",
            answers: { "rule:c1": { noul: 0.25 }, "rule.c1": { noul: 1 } },
            usage: { input_tokens: 12, output_tokens: 3 },
            usageBreakdown: singleResponseUsage(12, 3),
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe(
            apiUrl === undefined
                ? "https://api.typesafe.ai/v1/systemone"
                : "https://proxy.example/review/v1/systemone",
        );
        const init = requests[0]?.init;
        expect(init?.method).toBe("POST");
        expect(init?.redirect).toBe("error");
        expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer fixture-key",
        );
        expect(JSON.parse(String(init?.body))).toEqual({
            model: "jev-latest",
            state: "The sky is blue.",
            questions: {
                "rule:c1": { type: "noul", instructions: "Is the sky green?" },
                "rule.c1": { type: "noul", instructions: "Is the sky blue?" },
            },
        });
    });
}

const invalidCases: Array<{ name: string; body: unknown; error: string }> = [
    { name: "non-object payload", body: null, error: "no answer object" },
    {
        name: "array answers",
        body: { ...payload, answers: [] },
        error: "no answer object",
    },
    {
        name: "missing IDs",
        body: { ...payload, answers: { "rule.c1": { type: "noul", noul: 1 } } },
        error: "IDs do not match",
    },
    {
        name: "extra IDs",
        body: {
            ...payload,
            answers: { ...payload.answers, extra: { type: "noul", noul: 0 } },
        },
        error: "IDs do not match",
    },
    {
        name: "wrong ID with equal count",
        body: {
            ...payload,
            answers: {
                "rule.c1": { type: "noul", noul: 1 },
                wrong: { type: "noul", noul: 0 },
            },
        },
        error: "IDs do not match",
    },
    ...[
        {
            name: "missing type",
            answer: { noul: 0.25 },
            error: "invalid Noul answer",
        },
        {
            name: "wrong type",
            answer: { type: "score", noul: 0.25 },
            error: "invalid Noul answer",
        },
        { name: "null answer", answer: null, error: "invalid Noul answer" },
        {
            name: "missing probability",
            answer: { type: "noul" },
            error: "invalid Noul probability",
        },
        {
            name: "string probability",
            answer: { type: "noul", noul: "0.25" },
            error: "invalid Noul probability",
        },
        {
            name: "negative probability",
            answer: { type: "noul", noul: -0.01 },
            error: "invalid Noul probability",
        },
        {
            name: "probability over one",
            answer: { type: "noul", noul: 1.01 },
            error: "invalid Noul probability",
        },
    ].map(({ name, answer, error }) => ({
        name,
        body: {
            ...payload,
            answers: { ...payload.answers, "rule:c1": answer },
        },
        error,
    })),
    ...[undefined, null, " ", 42].map((model) => ({
        name: `invalid model ${JSON.stringify(model)}`,
        body: { ...payload, model },
        error: "invalid model",
    })),
    ...[
        undefined,
        { input_tokens: 12 },
        { input_tokens: -1, output_tokens: 3 },
        { input_tokens: 12, output_tokens: 0.5 },
        { input_tokens: "12", output_tokens: 3 },
        { input_tokens: 12, output_tokens: 9007199254740992 },
    ].map((usage) => ({
        name: `invalid usage ${JSON.stringify(usage)}`,
        body: { ...payload, usage },
        error: "invalid token usage",
    })),
];

for (const { name, body, error } of invalidCases) {
    test(`TypeSafe rejects ${name} without retrying or filling missing data`, async () => {
        let requests = 0;
        const evaluate = createTypeSafeEvaluator({
            apiKey: "fixture-key",
            fetch: async () => {
                requests += 1;
                return Response.json(body);
            },
        });
        let failure: unknown;
        try {
            await evaluate(input);
        } catch (caught) {
            failure = caught;
        }
        expectProviderUsageError(failure, [
            { stage: "typesafe-attempt-1", kind: "integrity", status: 200 },
        ]);
        expect(failure instanceof Error ? failure.message : "").toContain(
            error,
        );
        expect(requests).toBe(1);
    });
}

const malformedBodies: Array<[string, string]> = [
    [
        JSON.stringify(payload).replace('"noul":0.25', '"noul":1e400'),
        "invalid Noul probability",
    ],
    ['{"private-state":"fixture-key",', "no answer object"],
];

for (const [body, message] of malformedBodies) {
    test(`TypeSafe rejects malformed or non-finite raw JSON (${message})`, async () => {
        const evaluate = createTypeSafeEvaluator({
            apiKey: "fixture-key",
            fetch: async () =>
                new Response(body, {
                    headers: { "content-type": "application/json" },
                }),
        });
        let failure: unknown;
        try {
            await evaluate(input);
        } catch (caught) {
            failure = caught;
        }
        expectProviderUsageError(failure, [
            { stage: "typesafe-attempt-1", kind: "integrity", status: 200 },
        ]);
        expect(failure instanceof Error ? failure.message : "").toContain(
            message,
        );
        expect(failure instanceof Error ? failure.message : "").not.toContain(
            "fixture-key",
        );
    });
}

for (const scenario of [
    { status: 400, errorType: "max_tokens_exceeded", limit: true },
    { status: 401, errorType: "max_tokens_exceeded", limit: false },
    { status: 400, errorType: "invalid_request", limit: false },
    { status: 413, errorType: "max_tokens_exceeded", limit: false },
]) {
    test(`TypeSafe normalizes HTTP ${scenario.status} / ${scenario.errorType}`, async () => {
        let requests = 0;
        const evaluate = createTypeSafeEvaluator({
            apiKey: "fixture-key",
            fetch: async () => {
                requests += 1;
                return Response.json(
                    {
                        detail: {
                            error_type: scenario.errorType,
                            message: "fixture-key PRIVATE_CODE",
                        },
                    },
                    { status: scenario.status },
                );
            },
        });
        try {
            await evaluate(input);
            throw new Error("Expected evaluation to fail");
        } catch (error) {
            expect(error instanceof InputLimitError).toBe(scenario.limit);
            expect(error instanceof Error ? error.message : "").toBe(
                scenario.limit
                    ? "Review input exceeds the provider token limit."
                    : `TypeSafe request failed (HTTP ${scenario.status}). Raw error details are omitted.`,
            );
            expectProviderUsageError(error, [
                {
                    stage: "typesafe-attempt-1",
                    kind: "integrity",
                    status: scenario.status,
                },
            ]);
            expect(requests).toBe(1);
        }
    });
}

test("TypeSafe retains unknown usage from successful SDK retries", async () => {
    let requests = 0;
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: async () => {
            requests += 1;
            if (requests === 1) {
                return Response.json(
                    { message: "temporary" },
                    {
                        status: 503,
                        headers: { "retry-after-ms": "0" },
                    },
                );
            }
            return Response.json(payload);
        },
    });

    const result = await evaluate(input);

    expect(requests).toBe(2);
    expect(result.usageBreakdown).toEqual({
        evaluation: { requests: 1, input_tokens: 12, output_tokens: 3 },
        integrity: {
            requests: 0,
            input_tokens: 0,
            output_tokens: 0,
            unknownUsageRequests: 1,
        },
    });
});

test("concurrent TypeSafe evaluations keep retry usage isolated", async () => {
    const requestsByState = new Map<string, number>();
    let firstWaveCount = 0;
    let releaseFirstWave: () => void = () => {};
    const bothFirstResponses = new Promise<void>((resolve) => {
        releaseFirstWave = resolve;
    });
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: async (_url, init) => {
            const request: { state: string } = JSON.parse(String(init?.body));
            const attempt = requestsByState.get(request.state) ?? 0;
            requestsByState.set(request.state, attempt + 1);
            if (attempt > 0) return Response.json(payload);

            const response =
                request.state === "first"
                    ? Response.json(
                          { message: "temporary" },
                          {
                              status: 503,
                              headers: { "retry-after-ms": "0" },
                          },
                      )
                    : Response.json({
                          ...payload,
                          usage: { input_tokens: 24, output_tokens: 5 },
                      });
            firstWaveCount += 1;
            if (firstWaveCount === 2) releaseFirstWave();
            await bothFirstResponses;
            return response;
        },
    });

    const [first, second] = await Promise.all([
        evaluate({ ...input, state: "first" }),
        evaluate({ ...input, state: "second" }),
    ]);

    expect(requestsByState.get("first")).toBe(2);
    expect(requestsByState.get("second")).toBe(1);
    expect(first.usageBreakdown).toEqual({
        evaluation: { requests: 1, input_tokens: 12, output_tokens: 3 },
        integrity: {
            requests: 0,
            input_tokens: 0,
            output_tokens: 0,
            unknownUsageRequests: 1,
        },
    });
    expect(second.usageBreakdown).toEqual(singleResponseUsage(24, 5));
});

test("TypeSafe preserves earlier retry attempts on token-limit errors", async () => {
    let requests = 0;
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: async () => {
            requests += 1;
            if (requests === 1) {
                return Response.json(
                    { message: "temporary" },
                    {
                        status: 503,
                        headers: { "retry-after-ms": "0" },
                    },
                );
            }
            return Response.json(
                {
                    detail: {
                        error_type: "max_tokens_exceeded",
                        message: "private",
                    },
                },
                { status: 400 },
            );
        },
    });

    try {
        await evaluate(input);
        throw new Error("Expected evaluation to fail");
    } catch (error) {
        expect(error).toBeInstanceOf(InputLimitError);
        expect(
            error instanceof InputLimitError ? error.usage : undefined,
        ).toEqual([
            { stage: "typesafe-attempt-1", kind: "integrity", status: 503 },
            { stage: "typesafe-attempt-2", kind: "integrity", status: 400 },
        ]);
    }
    expect(requests).toBe(2);
});

test("TypeSafe retains usage from all exhausted SDK status retries", async () => {
    let requests = 0;
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: async () => {
            requests += 1;
            return Response.json(
                { message: "fixture-key PRIVATE_CODE" },
                {
                    status: 503,
                    headers: { "retry-after-ms": "0" },
                },
            );
        },
    });
    let failure: unknown;
    try {
        await evaluate(input);
    } catch (caught) {
        failure = caught;
    }

    expectProviderUsageError(failure, [
        { stage: "typesafe-attempt-1", kind: "integrity", status: 503 },
        { stage: "typesafe-attempt-2", kind: "integrity", status: 503 },
        { stage: "typesafe-attempt-3", kind: "integrity", status: 503 },
    ]);
    expect(failure instanceof Error ? failure.message : "").toBe(
        "TypeSafe request failed (HTTP 503). Raw error details are omitted.",
    );
    expect(failure instanceof Error ? failure.message : "").not.toContain(
        "fixture-key",
    );
    expect(requests).toBe(3);
});

test("TypeSafe retains usage from exhausted transport retries without exposing the error", async () => {
    let requests = 0;
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: async () => {
            requests += 1;
            throw new Error("fixture-key transport detail");
        },
    });
    let failure: unknown;
    try {
        await evaluate(input);
    } catch (caught) {
        failure = caught;
    }

    expectProviderUsageError(failure, [
        { stage: "typesafe-attempt-1", kind: "integrity", status: 0 },
        { stage: "typesafe-attempt-2", kind: "integrity", status: 0 },
        { stage: "typesafe-attempt-3", kind: "integrity", status: 0 },
    ]);
    expect(failure instanceof Error ? failure.message : "").toBe(
        "TypeSafe request failed. Raw error details are omitted.",
    );
    expect(failure instanceof Error ? failure.message : "").not.toContain(
        "fixture-key",
    );
    expect(failure instanceof Error ? failure.message : "").not.toContain(
        "transport detail",
    );
    expect(requests).toBe(3);
});

test("zero and one probabilities and zero usage are valid and no confidence is invented", async () => {
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: async () =>
            Response.json({
                answers: {
                    "rule:c1": { type: "noul", noul: 0 },
                    "rule.c1": { type: "noul", noul: 1 },
                },
                model: "jev-1.13.0",
                usage: { input_tokens: 0, output_tokens: 0 },
            }),
    });
    expect(await evaluate(input)).toEqual({
        answers: { "rule:c1": { noul: 0 }, "rule.c1": { noul: 1 } },
        model: "jev-1.13.0",
        usage: { input_tokens: 0, output_tokens: 0 },
        usageBreakdown: singleResponseUsage(0, 0),
    });
});
