import { expect, test } from "bun:test";

import { InputLimitError, RequestBodyLimitError } from "@/src/review/decision.ts";
import { createClefEvaluator, createClefProbe } from "@/src/review/providers/cloudflare-clef.ts";
import type { ClefModel } from "@/src/type/api/config.ts";
import type { DecisionInput, Fetch } from "@/src/type/review/request.ts";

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
    createClefEvaluator({ accountId, apiToken, model, fetch });

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} uses the catalog URL, short body model and collision-free wire IDs`, async () => {
        const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
        const probe = createClefEvaluator({
            accountId,
            apiToken,
            model,
            fetch: async (url, init) => {
                requests.push({ url, init });
                return Response.json({ ...envelope, result: { ...result, model } });
            },
        });
        expect(await probe(input)).toEqual({
            model,
            answers: { "RULE:c1": { noul: 1 }, "RULE.c1": { noul: 0 } },
            usage: { input_tokens: 12, output_tokens: 2 },
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.url).toBe(`https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/run/@cf/cloudflare/${model}`);
        const init = requests[0]?.init;
        expect(init?.method).toBe("POST");
        expect(init?.redirect).toBe("error");
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer clef-fixture-token");
        expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
        expect(JSON.parse(String(init?.body))).toEqual({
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
            fetch: async () => new Response(body, {
                status: 200,
                headers: { "content-type": "application/json" },
            }),
        });
        expect(await probe({
            state: "The sky is blue. The grass is green.",
            questions: {
                "sky:blue": { type: "noul", instructions: "Is the sky described as blue?" },
                "sky.blue": { type: "noul", instructions: "Is the sky described as red?" },
            },
        })).toEqual({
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
        await expect(probe(input)).rejects.toThrow("Cloudflare returned an invalid success envelope.");
    });
}

const badResults: Array<{ name: string; payload: unknown; message: string }> = [
    { name: "missing result", payload: undefined, message: "invalid success envelope" },
    { name: "missing ID", payload: { ...result, answers: { q0: { type: "noul", noul: 1 } } }, message: "IDs do not match" },
    { name: "unexpected ID", payload: { ...result, answers: { ...result.answers, q2: { type: "noul", noul: 0 } } }, message: "IDs do not match" },
    { name: "internal ID on wire", payload: { ...result, answers: { "RULE:c1": { type: "noul", noul: 1 }, "RULE.c1": { type: "noul", noul: 0 } } }, message: "IDs do not match" },
    { name: "wrong type", payload: { ...result, answers: { ...result.answers, q0: { type: "score", noul: 1 } } }, message: "invalid Noul answer" },
    { name: "missing type", payload: { ...result, answers: { ...result.answers, q0: { noul: 1 } } }, message: "invalid Noul answer" },
    { name: "out-of-range probability", payload: { ...result, answers: { ...result.answers, q0: { type: "noul", noul: -0.01 } } }, message: "invalid Noul probability" },
    { name: "missing model", payload: { ...result, model: undefined }, message: "invalid model" },
    { name: "missing usage", payload: { ...result, usage: undefined }, message: "invalid token usage" },
];
for (const { name, payload, message } of badResults) {
    test(`Clef rejects ${name} rather than filling a result`, async () => {
        for (const model of ["clef", "clef-flash"] as const) {
            let requests = 0;
            const evaluate = withResponse(async () => {
                requests += 1;
                return Response.json({ ...envelope, result: payload });
            }, model);
            await expect(evaluate(input)).rejects.toThrow(message);
            expect(requests).toBe(1);
        }
    });
}

for (const scenario of [
    { status: 401, code: 10000, message: "HTTP 401" },
    { status: 400, code: 5007, message: "HTTP 400" },
    { status: 413, code: 3006, message: "HTTP 413" },
    { status: 429, code: 3036, message: "daily free allocation exhausted" },
    { status: 429, code: 3040, message: "capacity temporarily unavailable" },
    { status: 503, code: 1000, message: "HTTP 503" },
    { status: 302, code: 1000, message: "HTTP 302" },
]) {
    test(`Clef HTTP ${scenario.status}/${scenario.code} never retries or triggers token partitioning`, async () => {
        let requests = 0;
        const probe = withResponse(async () => {
            requests += 1;
            return Response.json({
                success: false,
                errors: [{ code: scenario.code, message: `${apiToken} PRIVATE_CODE max_tokens_exceeded` }],
                result,
            }, { status: scenario.status, headers: { "retry-after": "0" } });
        });
        let failure: unknown;
        try { await probe(input); } catch (error) { failure = error; }
        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(InputLimitError);
        expect(failure instanceof RequestBodyLimitError).toBe(scenario.status === 413);
        const message = failure instanceof Error ? failure.message : "";
        expect(message).toContain(scenario.message);
        expect(message).not.toContain(apiToken);
        expect(message).not.toContain("PRIVATE_CODE");
        expect(requests).toBe(1);
    });
}

for (const [body, message] of [
    ['{"private":"clef-fixture-token"', "invalid JSON"],
    [JSON.stringify(envelope).replace('"noul":1', '"noul":1e400'), "invalid Noul probability"],
] as const) {
    test(`Clef rejects raw ${message}`, async () => {
        const probe = withResponse(async () => new Response(body));
        await expect(probe(input)).rejects.toThrow(message);
    });
}

test("Clef sanitizes transport and interrupted-body failures without retrying", async () => {
    const transports: Fetch[] = [
        async () => { throw new Error(`${apiToken} PRIVATE_CODE`); },
        async () => new Response(new ReadableStream({
            start(controller) { controller.error(new Error(`${apiToken} PRIVATE_CODE`)); },
        })),
    ];
    for (const transport of transports) {
        let requests = 0;
        const probe = withResponse(async (url, init) => {
            requests += 1;
            return transport(url, init);
        });
        await expect(probe(input)).rejects.toThrow("Cloudflare transport failed. Raw error details are omitted; no retry was made.");
        expect(requests).toBe(1);
    }
});

test("Clef rejects empty/excess questions and keeps the smaller diagnostic body cap", async () => {
    let requests = 0;
    const fetch: Fetch = async () => { requests += 1; return Response.json(envelope); };
    for (const model of ["clef", "clef-flash"] as const) {
        const evaluate = withResponse(fetch, model);
        for (const count of [0, 65]) {
            const questions = Object.fromEntries(Array.from({ length: count }, (_, index) => [
                `rule:${index}`, { type: "noul" as const, instructions: "Is it blue?" },
            ]));
            await expect(evaluate({ state: "Blue", questions })).rejects.toThrow("between 1 and 64");
        }
        const probe = createClefProbe({ accountId, apiToken, model, fetch });
        await expect(probe({ ...input, state: "あ".repeat(6000) })).rejects.toThrow("16 KiB probe limit");
    }
    expect(requests).toBe(0);
});

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} sends structured review state above the diagnostic cap without local truncation`, async () => {
        const state = { source: "あ".repeat(6000), end: "source-end", nested: { enabled: true } };
        const bodies: string[] = [];
        const evaluate = withResponse(async (_url, init) => {
            bodies.push(String(init?.body));
            return Response.json({ ...envelope, result: { ...result, model } });
        }, model);
        expect(await evaluate({ ...input, state })).toEqual({
            model,
            answers: { "RULE:c1": { noul: 1 }, "RULE.c1": { noul: 0 } },
            usage: { input_tokens: 12, output_tokens: 2 },
        });
        expect(bodies).toHaveLength(1);
        expect(JSON.parse(bodies[0] ?? "{}").state).toEqual(state);
    });
}

test("Clef rejects an oversized UTF-8 review body, including question content, before HTTP", async () => {
    let requests = 0;
    const evaluate = withResponse(async () => { requests += 1; return Response.json(envelope); });
    const oversized = "あ".repeat(4_544_000);
    for (const request of [
        { ...input, state: oversized },
        { state: "Blue", questions: { rule: { type: "noul" as const, instructions: oversized } } },
    ]) {
        let failure: unknown;
        try { await evaluate(request); } catch (error) { failure = error; }
        expect(failure).toBeInstanceOf(RequestBodyLimitError);
        expect(failure).not.toBeInstanceOf(InputLimitError);
        expect(failure instanceof Error ? failure.message : "").toBe(
            "Clef request exceeds the 13 MiB body limit. No request was sent.",
        );
    }
    expect(requests).toBe(0);
});

test("Clef accepts 64 questions without changing their internal IDs", async () => {
    const questions = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [
        `rule:${index}`, { type: "noul" as const, instructions: "Blue?" },
    ]));
    const answers = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [
        `q${index}`, { type: "noul", noul: 0.25 },
    ]));
    const probe = withResponse(async () => Response.json({ ...envelope, result: { ...result, answers } }));
    const response = await probe({ state: "Blue", questions });
    expect(Object.keys(response.answers)).toHaveLength(64);
    expect(response.answers["rule:0"]).toEqual({ noul: 0.25 });
    expect(response.answers["rule:63"]).toEqual({ noul: 0.25 });
    expect(response.answers).not.toHaveProperty("q0");
});

test("Clef deadline covers a stalled response body and aborts the request", async () => {
    let signal: AbortSignal | null | undefined;
    let closeStream: (() => void) | undefined;
    let requests = 0;
    const probe = withResponse(async (_url, init) => {
        requests += 1;
        signal = init?.signal;
        return new Response(new ReadableStream({
            start(controller) { closeStream = () => controller.close(); },
        }));
    });
    try {
        await expect(probe(input)).rejects.toThrow("Cloudflare request timed out.");
        expect(signal?.aborted).toBe(true);
        expect(requests).toBe(1);
    } finally {
        closeStream?.();
    }
}, 15_000);
