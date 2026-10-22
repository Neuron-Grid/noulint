import { expect, test } from "bun:test";

import {
    InputLimitError,
    ProviderUsageError,
    RequestBodyLimitError,
} from "@/src/adapters/decision.ts";
import type { ClefUsageDiagnosticsOutcome } from "@/src/adapters/providers/clef/integrity.ts";
import {
    CLEF_DIAGNOSTIC_DEADLINE_MS,
    createClefProbe,
    createClefUsageDiagnostics,
} from "@/src/adapters/providers/cloudflare-clef.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import type { DecisionInput } from "@/src/audit/questions.ts";
import type { ClefModel } from "@/src/config/model.ts";

import { createClefTestTransport } from "@/test/clef-test-helpers.ts";
import { failureOf, scriptedTransport } from "@/test/transport-test-helpers.ts";

const accountId = "0123456789abcdef0123456789abcdef";
const apiToken = "clef-fixture-token";
const input: DecisionInput = {
    state: "The sky is blue.",
    questions: {
        "RULE:c1": { type: "noul", instructions: "Is the sky blue?" },
        "RULE.c1": { type: "noul", instructions: "Is the sky green?" },
    },
};

// Synthetic boundary fixture, separate from the authenticated observations below.
const result = {
    model: "clef",
    answers: { q1: { type: "noul", noul: 0 }, q0: { type: "noul", noul: 1 } },
    usage: { input_tokens: 12, output_tokens: 2 },
};
const envelope = { success: true, errors: [], messages: [], result };

const withResponse = (fetch: Fetch, model: ClefModel = "clef") =>
    createClefUsageDiagnostics({ accountId, apiToken, model, fetch });

const usageDiagnosticOf = (outcome: ClefUsageDiagnosticsOutcome) => {
    if (outcome.kind !== "usage-diagnostic")
        throw new Error(`Invalid CLEF test input: ${outcome.message}`);
    return outcome;
};

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} uses the catalog URL, short body model and collision-free wire IDs`, async () => {
        const transport = createClefTestTransport({
            answerById: { q0: 1, q1: 0 },
        });
        const evaluate = createClefUsageDiagnostics({
            accountId,
            apiToken,
            model,
            fetch: transport.fetch,
        });
        const response = usageDiagnosticOf(await evaluate(input));
        expect(response.kind).toBe("usage-diagnostic");
        expect(response.completeness).toBe("not-proven");
        expect(response.observedResult.model).toBe(model);
        expect(response.observedResult.answers).toEqual({
            "RULE:c1": { noul: 1 },
            "RULE.c1": { noul: 0 },
        });
        expect(response).not.toHaveProperty("model");
        expect(response).not.toHaveProperty("answers");
        expect(response).not.toHaveProperty("usage");
        expect(response).not.toHaveProperty("evidence");
        expect(response).not.toHaveProperty("integrityStatus");
        expect(
            transport.requests.filter(({ body }) => body.state === input.state),
        ).toHaveLength(3);
        expect(transport.requests[0]?.url).toBe(
            `https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/run/@cf/cloudflare/${model}`,
        );
        const init = transport.requests[0]?.init;
        expect(init?.method).toBe("POST");
        expect(init?.redirect).toBe("error");
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer clef-fixture-token",
        );
        expect(new Headers(init?.headers).get("content-type")).toBe(
            "application/json",
        );
        expect(transport.requests[0]?.body).toEqual({
            model,
            state: "The sky is blue.",
            questions: {
                q0: { type: "noul", instructions: "Is the sky blue?" },
                q1: { type: "noul", instructions: "Is the sky green?" },
            },
        });
    });
}

// Reconstructed from validated response fields observed on 2026-10-08, not a raw HTTP capture.
// These offline replays do not assert that future model probabilities will be identical.
const observedResponses = [
    {
        model: "clef-flash",
        body: '{"success":true,"errors":[],"messages":[],"result":{"model":"clef-flash","answers":{"q0":{"type":"noul","noul":0.9761},"q1":{"type":"noul","noul":0.0568}},"usage":{"input_tokens":237,"output_tokens":0}}}',
        answers: { "sky:blue": { noul: 0.9761 }, "sky.blue": { noul: 0.0568 } },
    },
    {
        model: "clef",
        body: '{"success":true,"errors":[],"messages":[],"result":{"model":"clef","answers":{"q0":{"type":"noul","noul":0.9892},"q1":{"type":"noul","noul":0.0282}},"usage":{"input_tokens":237,"output_tokens":0}}}',
        answers: { "sky:blue": { noul: 0.9892 }, "sky.blue": { noul: 0.0282 } },
    },
] as const;

for (const { model, body, answers } of observedResponses) {
    test(`${model} replays the observed success envelope, zero output usage and restored IDs`, async () => {
        const probe = createClefProbe({
            accountId,
            apiToken,
            model,
            fetch: async () =>
                new Response(body, {
                    status: 200,
                    headers: { "content-type": "application/json" },
                }),
        });
        expect(
            await probe({
                state: "The sky is blue. The grass is green.",
                questions: {
                    "sky:blue": {
                        type: "noul",
                        instructions: "Is the sky described as blue?",
                    },
                    "sky.blue": {
                        type: "noul",
                        instructions: "Is the sky described as red?",
                    },
                },
            }),
        ).toEqual({
            model,
            answers,
            usage: { input_tokens: 237, output_tokens: 0 },
        });
    });
}

const badEnvelopes = [
    result,
    { ...envelope, success: false },
    { ...envelope, errors: [{ code: 1000, message: apiToken }] },
    { ...envelope, errors: undefined },
    { ...envelope, messages: null },
];
for (const [index, body] of badEnvelopes.entries()) {
    test(`Clef rejects invalid success envelope ${index} without exposing the body`, async () => {
        const probe = withResponse(async () => Response.json(body));
        await expect(probe(input)).rejects.toThrow(
            "Cloudflare returned an invalid success envelope.",
        );
    });
}

test("Clef rejects invalid UTF-8 in success and error bodies without exposing raw content", async () => {
    const invalidUtf8MessagesBody = new Uint8Array([
        ...new TextEncoder().encode(
            `{"success":true,"errors":[],"messages":["${apiToken} `,
        ),
        0xff,
        ...new TextEncoder().encode(
            ` PRIVATE_CODE"],"result":${JSON.stringify(result)}}`,
        ),
    ]);

    for (const status of [200, 503]) {
        const probe = createClefProbe({
            accountId,
            apiToken,
            fetch: async () =>
                new Response(invalidUtf8MessagesBody.slice(), { status }),
        });
        const failure = await failureOf(probe(input));
        expect(failure).toBeInstanceOf(Error);
        const message = failure instanceof Error ? failure.message : "";
        expect(message).toContain("Cloudflare response was not valid UTF-8");
        expect(message).not.toContain(apiToken);
        expect(message).not.toContain("PRIVATE_CODE");
    }
});

test("Clef accepts a valid Unicode replacement character in messages", async () => {
    const body = JSON.stringify({ ...envelope, messages: ["\uFFFD"] });
    const probe = createClefProbe({
        accountId,
        apiToken,
        fetch: async () => new Response(body),
    });
    const resultWithReplacement = await probe(input);

    expect(resultWithReplacement.answers).toEqual({
        "RULE:c1": { noul: 1 },
        "RULE.c1": { noul: 0 },
    });
});

const badResults: Array<{ name: string; payload: unknown; message: string }> = [
    {
        name: "missing result",
        payload: undefined,
        message: "invalid success envelope",
    },
    {
        name: "missing ID",
        payload: { ...result, answers: { q0: { type: "noul", noul: 1 } } },
        message: "IDs do not match",
    },
    {
        name: "unexpected ID",
        payload: {
            ...result,
            answers: { ...result.answers, q2: { type: "noul", noul: 0 } },
        },
        message: "IDs do not match",
    },
    {
        name: "internal ID on wire",
        payload: {
            ...result,
            answers: {
                "RULE:c1": { type: "noul", noul: 1 },
                "RULE.c1": { type: "noul", noul: 0 },
            },
        },
        message: "IDs do not match",
    },
    {
        name: "wrong type",
        payload: {
            ...result,
            answers: { ...result.answers, q0: { type: "score", noul: 1 } },
        },
        message: "invalid Noul answer",
    },
    {
        name: "missing type",
        payload: { ...result, answers: { ...result.answers, q0: { noul: 1 } } },
        message: "invalid Noul answer",
    },
    {
        name: "out-of-range probability",
        payload: {
            ...result,
            answers: { ...result.answers, q0: { type: "noul", noul: -0.01 } },
        },
        message: "invalid Noul probability",
    },
    {
        name: "missing model",
        payload: { ...result, model: undefined },
        message: "invalid result schema",
    },
    {
        name: "missing usage",
        payload: { ...result, usage: undefined },
        message: "invalid result schema",
    },
];
for (const { name, payload, message } of badResults) {
    test(`Clef rejects ${name} rather than filling a result`, async () => {
        const transport = scriptedTransport(() =>
            Response.json({ ...envelope, result: payload }),
        );
        const evaluate = withResponse(transport.fetch);
        await expect(evaluate(input)).rejects.toThrow(message);
        expect(transport.calls).toHaveLength(1);
    });
}

for (const scenario of [
    { status: 401, code: 10000, message: "HTTP 401" },
    { status: 400, code: 5007, message: "HTTP 400" },
    { status: 413, code: 3006, message: "HTTP 413" },
    { status: 413, code: 5021, message: "context estimate exceeded" },
    { status: 429, code: 3036, message: "daily free allocation exhausted" },
    { status: 429, code: 4006, message: "daily free allocation exhausted" },
    { status: 429, code: 3040, message: "capacity temporarily unavailable" },
    { status: 503, code: 1000, message: "HTTP 503" },
    { status: 302, code: 1000, message: "HTTP 302" },
]) {
    test(`Clef HTTP ${scenario.status}/${scenario.code} never retries or triggers token partitioning`, async () => {
        const transport = scriptedTransport(() =>
            Response.json(
                {
                    success: false,
                    errors: [
                        {
                            code: scenario.code,
                            message: `${apiToken} PRIVATE_CODE max_tokens_exceeded`,
                        },
                    ],
                    result,
                },
                { status: scenario.status, headers: { "retry-after": "0" } },
            ),
        );
        const probe = withResponse(transport.fetch);
        const failure = await failureOf(probe(input));
        expect(failure).toBeInstanceOf(Error);
        expect(failure).toBeInstanceOf(ProviderUsageError);
        expect(failure instanceof InputLimitError).toBe(
            scenario.status === 413 && scenario.code === 5021,
        );
        expect(failure instanceof RequestBodyLimitError).toBe(
            scenario.status === 413 && scenario.code !== 5021,
        );
        if (failure instanceof ProviderUsageError) {
            expect(failure.usage).toEqual([
                { stage: "actual-1", status: scenario.status },
            ]);
        }
        const message = failure instanceof Error ? failure.message : "";
        expect(message).toContain(scenario.message);
        expect(message).not.toContain(apiToken);
        expect(message).not.toContain("PRIVATE_CODE");
        expect(transport.calls).toHaveLength(1);
    });
}

test("Clef keeps actual HTTP 413 as an input limit without disabling later diagnostics", async () => {
    const transport = createClefTestTransport({ ceiling: 4096 });
    const firstRejected = scriptedTransport(({ index, url, init }) =>
        index === 0
            ? Response.json(
                  {
                      success: false,
                      errors: [
                          { code: 5021, message: "context estimate exceeded" },
                      ],
                      messages: [],
                  },
                  { status: 413 },
              )
            : transport.fetch(url, init),
    );
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: firstRejected.fetch,
    });
    const failure = await failureOf(evaluate(input));

    expect(failure).toBeInstanceOf(InputLimitError);
    expect(failure).toBeInstanceOf(ProviderUsageError);
    if (failure instanceof ProviderUsageError) {
        expect(failure.usage).toEqual([{ stage: "actual-1", status: 413 }]);
    }
    const diagnostic = usageDiagnosticOf(await evaluate(input));
    expect(diagnostic.kind).toBe("usage-diagnostic");
    expect(diagnostic.completeness).toBe("not-proven");
    expect(diagnostic.observedResult.answers).toEqual({
        "RULE:c1": { noul: 0.25 },
        "RULE.c1": { noul: 0.25 },
    });
    expect(firstRejected.calls.length).toBeGreaterThan(1);
});

for (const [body, message] of [
    ['{"private":"clef-fixture-token"', "invalid JSON"],
    [
        JSON.stringify(envelope).replace('"noul":1', '"noul":1e400'),
        "invalid JSON",
    ],
] as const) {
    test(`Clef rejects raw ${message}`, async () => {
        const probe = withResponse(async () => new Response(body));
        await expect(probe(input)).rejects.toThrow(message);
    });
}

test("Clef sanitizes transport and interrupted-body failures without retrying", async () => {
    const transports: Fetch[] = [
        async () => {
            throw new Error(`${apiToken} PRIVATE_CODE`);
        },
        async () =>
            new Response(
                new ReadableStream({
                    start(controller) {
                        controller.error(new Error(`${apiToken} PRIVATE_CODE`));
                    },
                }),
            ),
    ];
    for (const failing of transports) {
        const transport = scriptedTransport(({ url, init }) =>
            failing(url, init),
        );
        const probe = withResponse(transport.fetch);
        const failure = await failureOf(probe(input));
        expect(failure).toBeInstanceOf(ProviderUsageError);
        if (failure instanceof ProviderUsageError) {
            expect(failure.message).toBe(
                "Cloudflare transport failed. Raw error details are omitted; no retry was made.",
            );
            expect(failure.usage).toEqual([{ stage: "actual-1", status: 0 }]);
        }
        expect(transport.calls).toHaveLength(1);
    }
});

test("Clef rejects empty/excess questions and keeps the smaller diagnostic body cap", async () => {
    const transport = scriptedTransport(() => Response.json(envelope));
    const { fetch } = transport;
    for (const model of ["clef", "clef-flash"] as const) {
        const evaluate = withResponse(fetch, model);
        for (const count of [0, 65]) {
            const questions = Object.fromEntries(
                Array.from({ length: count }, (_, index) => [
                    `rule:${index}`,
                    { type: "noul" as const, instructions: "Is it blue?" },
                ]),
            );
            expect(await evaluate({ state: "Blue", questions })).toEqual({
                kind: "invalid-input",
                completeness: "not-proven",
                message:
                    "Clef requires between 1 and 64 questions. No request was sent.",
            });
        }
        const probe = createClefProbe({ accountId, apiToken, model, fetch });
        await expect(
            probe({ ...input, state: "あ".repeat(6000) }),
        ).rejects.toThrow("16 KiB probe limit");
    }
    expect(transport.calls).toEqual([]);
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} sends structured review state above the diagnostic cap without local truncation`, async () => {
        const state = {
            source: "あ".repeat(6000),
            end: "source-end",
            nested: { enabled: true },
        };
        const serializedState = `{"end":"source-end","nested":{"enabled":true},"source":"${state.source}"}`;
        const transport = createClefTestTransport();
        const evaluate = createClefUsageDiagnostics({
            accountId,
            apiToken,
            model,
            fetch: transport.fetch,
        });
        const response = usageDiagnosticOf(await evaluate({ ...input, state }));
        expect(response.kind).toBe("usage-diagnostic");
        expect(response.completeness).toBe("not-proven");
        expect(response.observedResult.model).toBe(model);
        expect(response.observedResult.answers).toEqual({
            "RULE:c1": { noul: 0.25 },
            "RULE.c1": { noul: 0.25 },
        });
        expect(
            transport.requests.filter(
                ({ body }) => body.state === serializedState,
            ),
        ).toHaveLength(3);
        expect(transport.requests[0]?.body.state).toBe(serializedState);
    });
}

test("Clef rejects an oversized UTF-8 review body, including question content, before HTTP", async () => {
    const transport = scriptedTransport(() => Response.json(envelope));
    const evaluate = withResponse(transport.fetch);
    const oversized = "あ".repeat(4_544_000);
    for (const request of [
        { ...input, state: oversized },
        {
            state: "Blue",
            questions: {
                rule: { type: "noul" as const, instructions: oversized },
            },
        },
    ]) {
        const failure = await failureOf(evaluate(request));
        expect(failure).toBeInstanceOf(RequestBodyLimitError);
        expect(failure).not.toBeInstanceOf(InputLimitError);
        expect(failure instanceof Error ? failure.message : "").toBe(
            "Clef request exceeds the 13 MiB body limit. No request was sent.",
        );
    }
    expect(transport.calls).toEqual([]);
});

test("Clef accepts 64 questions without changing their internal IDs", async () => {
    const questions = Object.fromEntries(
        Array.from({ length: 64 }, (_, index) => [
            `rule:${index}`,
            { type: "noul" as const, instructions: "Blue?" },
        ]),
    );
    const transport = createClefTestTransport();
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    const response = usageDiagnosticOf(
        await evaluate({ state: "Blue", questions }),
    );
    expect(Object.keys(response.observedResult.answers)).toHaveLength(64);
    expect(response.observedResult.answers["rule:0"]).toEqual({ noul: 0.25 });
    expect(response.observedResult.answers["rule:63"]).toEqual({ noul: 0.25 });
    expect(response.observedResult.answers).not.toHaveProperty("q0");
    expect(response.completeness).toBe("not-proven");
});

test("Clef deadline covers a stalled response body and aborts the request", async () => {
    const stalledStreams: ReadableStreamDefaultController[] = [];
    const transport = scriptedTransport(
        () =>
            new Response(
                new ReadableStream({
                    start(controller) {
                        stalledStreams.push(controller);
                    },
                }),
            ),
    );
    const probe = createClefProbe({
        accountId,
        apiToken,
        fetch: transport.fetch,
        deadlineMs: 1,
    });
    try {
        await expect(probe(input)).rejects.toThrow(
            "Cloudflare request timed out.",
        );
        expect(transport.calls).toHaveLength(1);
        expect(transport.calls[0]?.init?.signal?.aborted).toBe(true);
    } finally {
        for (const controller of stalledStreams) controller.close();
    }
}, 15_000);

test("Clef diagnostics default to a two-minute deadline and reject invalid ones before HTTP", () => {
    expect(CLEF_DIAGNOSTIC_DEADLINE_MS).toBe(120_000);
    const transport = scriptedTransport(() => Response.json(envelope));
    for (const deadlineMs of [0, -1, 1.5, Number.NaN]) {
        expect(() =>
            createClefProbe({
                accountId,
                apiToken,
                fetch: transport.fetch,
                deadlineMs,
            }),
        ).toThrow("Invalid Clef diagnostic deadline.");
    }
    expect(transport.calls).toEqual([]);
});
