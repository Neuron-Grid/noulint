import { expect, test } from "bun:test";

import {
    InputLimitError,
    ProviderUsageError,
    parseDecisionResponse,
} from "@/src/review/decision.ts";
import { createTypeSafeEvaluator } from "@/src/review/providers/typesafe.ts";
import type { DecisionInput } from "@/src/type/review/request.ts";
import type { ReviewUsageObservation } from "@/src/type/review/response.ts";
import {
    failureOf,
    scriptedTransport,
    type TransportCall,
} from "@/test/transport-test-helpers.ts";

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

const temporaryUnavailable = () =>
    Response.json(
        { message: "temporary" },
        { status: 503, headers: { "retry-after-ms": "0" } },
    );

test("provider usage errors retain an immutable copy of their observations", () => {
    const usage: ReviewUsageObservation[] = [
        { stage: "actual", inputTokens: 3, outputTokens: 1 },
    ];
    const error = new ProviderUsageError("failed", usage);

    const firstUsage = usage[0];
    if (firstUsage !== undefined && "inputTokens" in firstUsage)
        firstUsage.inputTokens = 99;
    usage.push({ stage: "later", status: 503 });

    expect(error).toBeInstanceOf(ProviderUsageError);
    expect(error.name).toBe("ProviderUsageError");
    expect(error.usage).toEqual([
        { stage: "actual", inputTokens: 3, outputTokens: 1 },
    ]);
    expect(Object.isFrozen(error.usage)).toBe(true);
    expect(Object.isFrozen(error.usage[0])).toBe(true);
    expect(Object.isFrozen(usage)).toBe(false);
    expect(Object.isFrozen(firstUsage)).toBe(false);
    expect(Object.isFrozen(error)).toBe(false);
    expect(Reflect.set(error, "usage", [])).toBe(false);
    expect(Reflect.defineProperty(error, "usage", { value: [] })).toBe(false);
});

for (const apiUrl of [undefined, "https://proxy.example/review/"]) {
    test(`TypeSafe validates and normalizes a complete HTTP response (${apiUrl ?? "default"})`, async () => {
        const transport = scriptedTransport(() => Response.json(payload));
        const requests = transport.calls;
        const evaluate = createTypeSafeEvaluator({
            apiKey: "fixture-key",
            ...(apiUrl === undefined ? {} : { apiUrl }),
            fetch: transport.fetch,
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
        const transport = scriptedTransport(() => Response.json(body));
        const evaluate = createTypeSafeEvaluator({
            apiKey: "fixture-key",
            fetch: transport.fetch,
        });
        const failure = await failureOf(evaluate(input));
        expectProviderUsageError(failure, [
            { stage: "typesafe-attempt-1", kind: "integrity", status: 200 },
        ]);
        expect(failure instanceof Error ? failure.message : "").toContain(
            error,
        );
        expect(transport.calls).toHaveLength(1);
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
        const failure = await failureOf(evaluate(input));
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
        const transport = scriptedTransport(() =>
            Response.json(
                {
                    detail: {
                        error_type: scenario.errorType,
                        message: "fixture-key PRIVATE_CODE",
                    },
                },
                { status: scenario.status },
            ),
        );
        const evaluate = createTypeSafeEvaluator({
            apiKey: "fixture-key",
            fetch: transport.fetch,
        });
        const error = await failureOf(evaluate(input));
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
        expect(transport.calls).toHaveLength(1);
    });
}

test("TypeSafe retains unknown usage from successful SDK retries", async () => {
    const transport = scriptedTransport(({ index }) =>
        index === 0 ? temporaryUnavailable() : Response.json(payload),
    );
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: transport.fetch,
    });

    const result = await evaluate(input);

    expect(transport.calls).toHaveLength(2);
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
    const stateOf = (init: RequestInit | undefined): string =>
        JSON.parse(String(init?.body)).state;
    const callsFor = (calls: readonly TransportCall[], state: string) =>
        calls.filter((call) => stateOf(call.init) === state);
    // Both first attempts are held until each evaluation has sent one.
    const firstWave = Promise.withResolvers<void>();
    const transport = scriptedTransport(async ({ init }, calls) => {
        const state = stateOf(init);
        if (callsFor(calls, state).length > 1) return Response.json(payload);
        const response =
            state === "first"
                ? temporaryUnavailable()
                : Response.json({
                      ...payload,
                      usage: { input_tokens: 24, output_tokens: 5 },
                  });
        if (calls.length === 2) firstWave.resolve();
        await firstWave.promise;
        return response;
    });
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: transport.fetch,
    });

    const [first, second] = await Promise.all([
        evaluate({ ...input, state: "first" }),
        evaluate({ ...input, state: "second" }),
    ]);

    expect(callsFor(transport.calls, "first")).toHaveLength(2);
    expect(callsFor(transport.calls, "second")).toHaveLength(1);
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
    const transport = scriptedTransport(({ index }) =>
        index === 0
            ? temporaryUnavailable()
            : Response.json(
                  {
                      detail: {
                          error_type: "max_tokens_exceeded",
                          message: "private",
                      },
                  },
                  { status: 400 },
              ),
    );
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: transport.fetch,
    });

    const error = await failureOf(evaluate(input));
    expect(error).toBeInstanceOf(InputLimitError);
    expect(error instanceof InputLimitError ? error.usage : undefined).toEqual([
        { stage: "typesafe-attempt-1", kind: "integrity", status: 503 },
        { stage: "typesafe-attempt-2", kind: "integrity", status: 400 },
    ]);
    expect(transport.calls).toHaveLength(2);
});

test("TypeSafe retains usage from all exhausted SDK status retries", async () => {
    const transport = scriptedTransport(() =>
        Response.json(
            { message: "fixture-key PRIVATE_CODE" },
            { status: 503, headers: { "retry-after-ms": "0" } },
        ),
    );
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: transport.fetch,
    });
    const failure = await failureOf(evaluate(input));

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
    expect(transport.calls).toHaveLength(3);
});

test("TypeSafe retains usage from exhausted transport retries without exposing the error", async () => {
    const transport = scriptedTransport(() => {
        throw new Error("fixture-key transport detail");
    });
    const evaluate = createTypeSafeEvaluator({
        apiKey: "fixture-key",
        fetch: transport.fetch,
    });
    const failure = await failureOf(evaluate(input));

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
    expect(transport.calls).toHaveLength(3);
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

test("decision responses parse to data and report the first invalid part", () => {
    const valid = {
        answers: { a: { type: "noul", noul: 0.25 } },
        model: "jev-1.13.0",
        usage: { input_tokens: 4, output_tokens: 1 },
    };

    expect(parseDecisionResponse(valid, ["a"])).toEqual({
        ok: true,
        result: {
            answers: { a: { noul: 0.25 } },
            model: "jev-1.13.0",
            usage: { input_tokens: 4, output_tokens: 1 },
        },
    });
    expect(parseDecisionResponse(valid, ["a", "b"])).toEqual({
        ok: false,
        reason: "Review response answer IDs do not match the request.",
    });
    // An invalid answer is reported before an invalid model.
    expect(
        parseDecisionResponse(
            { ...valid, answers: { a: { type: "noul", noul: 2 } }, model: "" },
            ["a"],
        ),
    ).toEqual({
        ok: false,
        reason: "Review response contains an invalid Noul probability.",
    });
});
