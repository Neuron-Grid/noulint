import { expect, test } from "bun:test";

import { InputLimitError, ProviderUsageError } from "@/src/review/decision.ts";
import { createClefEvaluator, createClefProbe } from "@/src/review/providers/cloudflare-clef.ts";
import type { DecisionInput, Fetch } from "@/src/type/review/request.ts";

import { createClefTestTransport } from "./clef-test-helpers.ts";

const accountId = "0123456789abcdef0123456789abcdef";
const apiToken = "clef-integrity-fixture-token";
const input: DecisionInput = {
    state: "source",
    questions: { rule: { type: "noul", instructions: "Does the source satisfy the rule?" } },
};
const fixedUsageInput: DecisionInput = {
    state: "source",
    questions: { rule: { type: "noul", instructions: "123456789" } },
};

const createProbeWithBody = (body: string) => createClefProbe({
    accountId,
    apiToken,
    fetch: async () => new Response(body, { status: 200 }),
});

const successEnvelope = (result: unknown) => JSON.stringify({
    success: true,
    errors: [],
    messages: [],
    result,
});

const validRawResult = {
    model: "clef",
    answers: { q0: { type: "noul", noul: 0.5 } },
    usage: { input_tokens: 12, output_tokens: 0 },
};

test("CLEF returns only the actual answer with evidence after stable usage checks", async () => {
    const transport = createClefTestTransport({
        ceiling: 4096,
        answerByState: { source: 0.91 },
    });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });

    const result = await evaluate(input);

    expect(result.answers).toEqual({ rule: { noul: 0.91 } });
    expect(result.model).toBe("clef");
    expect(result.evidence).toMatchObject({
        integrityStatus: "verified",
        method: "cloudflare-clef-usage-dense-plateau-v2",
    });
    expect(result.evidence.sourceHash).toBe("41cf6794ba4200b839c53531555f0f3998df4cbb01a4d5cb0b94e3ca5e23947d");
    expect(result.evidence.questionSetHash).toBe("b75517c84cddc2fc268a0d9741085b97b4b2c29b6f259facb668baf07868a7a3");
    expect(result.evidence.requestHash).toBe("ad34506423a76fdcb0994466c1f580a421799c7a61a07eea151a390fac9c55a8");
    const usageAt = (stage: string) => {
        const sample = result.evidence.usage.find((observation) => observation.stage === stage);
        if (sample === undefined) throw new Error(`Missing usage evidence stage: ${stage}`);
        return { inputTokens: sample.inputTokens, outputTokens: sample.outputTokens };
    };
    const baseline = usageAt("baseline-1");
    const actual = usageAt("actual-1");
    const probeOnly = usageAt("probe-only-1");
    const actualPlusProbe = usageAt("actual-plus-probe-1");
    const calibration = result.evidence.usage.filter(({ stage }) => stage.startsWith("calibration-padding-"));
    const plateau = calibration.slice(-3).map(({ inputTokens }) => inputTokens);
    const ceiling = calibration.at(-1)?.inputTokens;
    expect(plateau).toEqual([4096, 4096, 4096]);
    expect(usageAt("baseline-2")).toEqual(baseline);
    expect(usageAt("actual-2")).toEqual(actual);
    expect(usageAt("probe-only-2")).toEqual(probeOnly);
    expect(usageAt("actual-plus-probe-2")).toEqual(actualPlusProbe);
    expect(baseline.inputTokens).toBeLessThan(actual.inputTokens);
    expect(actual.inputTokens).toBeLessThan(actualPlusProbe.inputTokens);
    expect(actualPlusProbe.inputTokens).toBeLessThan(ceiling ?? 0);
    expect(Math.abs(
        (actualPlusProbe.inputTokens - actual.inputTokens) -
        (probeOnly.inputTokens - baseline.inputTokens),
    )).toBeLessThanOrEqual(3);
    expect(result.usage).toEqual({ input_tokens: actual.inputTokens, output_tokens: actual.outputTokens });
    expect(usageAt("actual-final")).toEqual(actual);
    expect(transport.requests.filter(({ body }) => body.state === "source")).toHaveLength(3);
    expect(transport.requests.filter(({ body }) => body.state.startsWith("source\n"))).toHaveLength(2);
});

test("CLEF rechecks a cached ceiling with fresh evidence and two growing probes", async () => {
    const transport = createClefTestTransport({ ceiling: 256_000 });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    await evaluate(input);
    const paddingPrefix = "0 ".repeat(32);
    const plateauPaddingLength = Math.max(...transport.requests
        .map(({ body }) => body.state)
        .filter((state) => state.startsWith(paddingPrefix))
        .map((state) => state.length));
    const requestCountBeforeCacheHit = transport.requests.length;

    const result = await evaluate(input);

    const cachedProbeRequests = transport.requests.slice(requestCountBeforeCacheHit)
        .filter(({ body }) => body.state.startsWith(paddingPrefix));
    expect(plateauPaddingLength).toBe(270_336);
    expect(cachedProbeRequests.map(({ body }) => body.state.length)).toEqual([274_432, 278_528]);
    expect(cachedProbeRequests).toHaveLength(2);
    expect(result.evidence.usage.map(({ stage }) => stage).filter((stage) => stage.startsWith("ceiling-recheck-")))
        .toEqual(["ceiling-recheck-1", "ceiling-recheck-2"]);
    expect(result.evidence.usage.some(({ stage }) => stage.startsWith("calibration-padding-"))).toBe(false);
    const actual = result.evidence.usage.find(({ stage }) => stage === "actual-1");
    if (actual === undefined) throw new Error("Missing actual usage evidence.");
    expect(result.usage).toEqual({ input_tokens: actual.inputTokens, output_tokens: actual.outputTokens });
});

// Independent synthetic response ceilings, not live model-limit measurements.
for (const { model, ceiling } of [
    { model: "clef", ceiling: 250_000 },
    { model: "clef-flash", ceiling: 256_000 },
] as const) {
    test(`${model} refines a synthetic clipped ceiling before the 330 kB body guard`, async () => {
        const transport = createClefTestTransport({ ceiling });
        let bodyGuardHits = 0;
        const fetch: Fetch = async (url, init) => {
            const response = await transport.fetch(url, init);
            const bodyBytes = new TextEncoder().encode(String(init?.body)).byteLength;
            if (bodyBytes <= 330_000) return response;
            bodyGuardHits += 1;
            return Response.json({
                success: false,
                errors: [{ code: 3006, message: "synthetic body guard" }],
                messages: [],
            }, { status: 413 });
        };
        const evaluate = createClefEvaluator({ accountId, apiToken, model, fetch });

        const result = await evaluate(fixedUsageInput);
        const calibration = result.evidence.usage.filter(({ stage }) =>
            stage.startsWith("calibration-padding-"),
        );
        const paddingRequests = transport.requests
            .filter(({ body }) => body.state.startsWith("0 ".repeat(32)));
        const paddingLengths = paddingRequests.map(({ body }) => body.state.length);
        const usageAtPaddingLength = (length: number) => {
            const request = paddingRequests.find(({ body }) => body.state.length === length);
            if (request === undefined) throw new Error(`Missing padding request at ${length} characters.`);
            return request.usage.input_tokens;
        };

        expect(paddingRequests[0]?.body.state).toBe("0 ".repeat(32));
        expect(calibration[0]?.inputTokens).toBe(213);
        expect([65536, 131072, 262144].map(usageAtPaddingLength))
            .toEqual([65685, 131221, ceiling]);
        expect(calibration.slice(-3).map(({ inputTokens }) => inputTokens))
            .toEqual([ceiling, ceiling, ceiling]);
        expect(paddingLengths.slice(-3)).toEqual([262_144, 266_240, 270_336]);
        expect(Math.max(...transport.requests.map(({ init }) =>
            new TextEncoder().encode(String(init?.body)).byteLength,
        ))).toBeLessThan(330_000);
        expect(bodyGuardHits).toBe(0);
        expect(result.evidence.method).toBe("cloudflare-clef-usage-dense-plateau-v2");
    });
}

for (const model of ["clef", "clef-flash"] as const) {
    test(`${model} replays captured input usage offline with synthetic output variance`, async () => {
        const transport = createClefTestTransport({ ceiling: 4096 });
        const shortState = "s".repeat(52);
        const mediumState = "m".repeat(4160);
        // Only the input-token counters are captured; calibration and output variance are synthetic.
        const observedTokens = new Map([
            [0, 149],
            [52, 168],
            [1041, 374],
            [1093, 392],
            [4160, 1669],
            [5201, 1893],
        ]);
        const observedProbabilities = new Map([
            [shortState, [0.21, 0.83, 0.47]],
            [mediumState, [0.31, 0.72, 0.54]],
        ]);
        const occurrences = new Map<string, number>();
        const fetch: Fetch = async (url, init) => {
            await transport.fetch(url, init);
            const captured = transport.requests.at(-1);
            if (captured === undefined) throw new Error("Missing synthetic CLEF request.");
            const { body } = captured;
            const occurrence = occurrences.get(body.state) ?? 0;
            occurrences.set(body.state, occurrence + 1);
            let inputTokens = observedTokens.get(body.state.length);
            if (inputTokens === undefined && body.state.startsWith("0 ")) {
                inputTokens = Math.min(4096, 149 + body.state.length);
            }
            if (inputTokens === undefined) {
                throw new Error(`No offline usage fixture for state length ${body.state.length}.`);
            }
            const probability = observedProbabilities.get(body.state)?.[occurrence] ?? 0.5;
            return Response.json({
                success: true,
                errors: [],
                messages: [],
                result: {
                    model: body.model,
                    answers: Object.fromEntries(Object.keys(body.questions).map((id) => [
                        id,
                        { type: "noul", noul: probability },
                    ])),
                    usage: { input_tokens: inputTokens, output_tokens: occurrence + 1 },
                },
            });
        };
        const evaluate = createClefEvaluator({ accountId, apiToken, model, fetch });
        const makeObservedInput = (state: string): DecisionInput => ({
            ...fixedUsageInput,
            state,
        });
        const shortResult = await evaluate(makeObservedInput(shortState));
        const mediumResult = await evaluate(makeObservedInput(mediumState));
        const sampleAt = (result: typeof shortResult, stage: string) => {
            const sample = result.evidence.usage.find((observation) => observation.stage === stage);
            if (sample === undefined) throw new Error(`Missing usage evidence stage: ${stage}`);
            return sample;
        };

        expect(sampleAt(shortResult, "baseline-1").inputTokens).toBe(149);
        expect(sampleAt(shortResult, "actual-1").inputTokens).toBe(168);
        expect(sampleAt(shortResult, "probe-only-1").inputTokens).toBe(374);
        expect(sampleAt(shortResult, "actual-plus-probe-1").inputTokens).toBe(392);
        expect(sampleAt(mediumResult, "actual-1").inputTokens).toBe(1669);
        expect(sampleAt(mediumResult, "probe-only-1").inputTokens).toBe(374);
        expect(sampleAt(mediumResult, "actual-plus-probe-1").inputTokens).toBe(1893);
        expect(["actual-1", "actual-2", "actual-final"].map((stage) =>
            sampleAt(shortResult, stage).inputTokens,
        )).toEqual([168, 168, 168]);
        expect(["actual-1", "actual-2", "actual-final"].map((stage) =>
            sampleAt(shortResult, stage).outputTokens,
        )).toEqual([1, 2, 3]);
        expect(shortResult.answers).toEqual({ rule: { noul: 0.21 } });
        expect(shortResult.usage).toEqual({ input_tokens: 168, output_tokens: 1 });
    });
}

test("CLEF fails closed on synthetic calibration HTTP 413/code 5021 and retains prior usage", async () => {
    const transport = createClefTestTransport({ ceiling: 4096 });
    const paddingPrefix = "0 ".repeat(32);
    const fetch: Fetch = async (url, init) => {
        const response = await transport.fetch(url, init);
        const captured = transport.requests.at(-1);
        if (captured?.body.state.startsWith(paddingPrefix)) {
            return Response.json({
                success: false,
                errors: [{ code: 5021, message: "synthetic context estimate" }],
                messages: [],
            }, { status: 413 });
        }
        return response;
    };
    const evaluate = createClefEvaluator({ accountId, apiToken, model: "clef", fetch });
    let failure: unknown;
    try { await evaluate(input); } catch (error) { failure = error; }

    expect(failure).toBeInstanceOf(ProviderUsageError);
    expect(failure).not.toBeInstanceOf(InputLimitError);
    if (failure instanceof ProviderUsageError) {
        expect(failure.message).toContain("conformance hit the Hosted context estimate limit");
        expect(failure.usage).toEqual([
            { stage: "actual-1", inputTokens: 179, outputTokens: 1 },
            { stage: "baseline-1", inputTokens: 173, outputTokens: 1 },
            { stage: "baseline-2", inputTokens: 173, outputTokens: 1 },
            { stage: "calibration-padding-1", status: 413 },
        ]);
    }
    const requestCount = transport.requests.length;
    await expect(evaluate(input)).rejects.toThrow("disabled after an inconclusive response");
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF rejects a changed baseline when reusing a cached calibration", async () => {
    const transport = createClefTestTransport({
        ceiling: 4096,
        inputTokenAdjustmentsByState: { "": [0, 0, 0, 1, 1] },
    });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    await evaluate(input);

    await expect(evaluate(input)).rejects.toThrow("baseline changed since calibration");
});

test("CLEF rejects a changed cached ceiling and disables the evaluator", async () => {
    const transport = createClefTestTransport({ ceiling: 4096 });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    await evaluate(input);
    transport.setCeiling(2048);

    await expect(evaluate(input)).rejects.toThrow("usage ceiling changed");
    const requestCount = transport.requests.length;
    await expect(evaluate(input)).rejects.toThrow("disabled after an inconclusive response");
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF rejects a plateau reached without two unsaturated growth steps", async () => {
    const transport = createClefTestTransport({ ceiling: 200 });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });

    await expect(evaluate(input)).rejects.toThrow("fewer than two distinct unsaturated usage growth steps");
});

test("CLEF rejects padding increments below the 32-token minimum", async () => {
    const transport = createClefTestTransport({ ceiling: 4096, stateCharactersPerToken: 33 });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    const sufficientlyLongInput = { ...input, state: "x".repeat(33) };

    await expect(evaluate(sufficientlyLongInput)).rejects.toThrow("padding increments must each be at least 32 tokens");
});

for (const scenario of [
    { name: "baseline", state: "", message: "baseline across evaluation" },
    { name: "actual", state: "source", message: "actual across evaluation" },
]) {
    test(`CLEF rejects closing ${scenario.name} usage drift`, async () => {
        const transport = createClefTestTransport({
            ceiling: 4096,
            inputTokenAdjustmentsByState: { [scenario.state]: [0, 0, 1] },
        });
        const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });

        await expect(evaluate(input)).rejects.toThrow(scenario.message);
    });
}

test("CLEF maps an actual input without suffix-probe headroom to InputLimitError", async () => {
    const transport = createClefTestTransport({ ceiling: 1024 });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });

    await expect(evaluate(input)).rejects.toBeInstanceOf(InputLimitError);
});

test("CLEF fails closed when bounded calibration cannot establish a usage plateau", async () => {
    const transport = createClefTestTransport({ ceiling: 100 });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    let failure: unknown;
    try {
        await evaluate(input);
    } catch (error) {
        failure = error;
    }

    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(InputLimitError);
    expect(failure instanceof Error ? failure.message : "").toContain("usage plateau was not established");
    expect(transport.requests.length).toBeLessThanOrEqual(29);
    expect(transport.requests.every(({ init }) =>
        new TextEncoder().encode(String(init?.body)).byteLength <= 13 * 1024 * 1024
    )).toBe(true);
    const requestCount = transport.requests.length;
    await expect(evaluate(input)).rejects.toThrow("disabled after an inconclusive response");
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF disables this evaluator after unstable actual usage", async () => {
    const state = "unstable-source";
    const transport = createClefTestTransport({
        ceiling: 4096,
        inputTokenOverridesByState: { [state]: [200, 201] },
    });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    const unstableInput = { ...input, state };

    await expect(evaluate(unstableInput)).rejects.toThrow("actual usage was unstable");
    const requestCount = transport.requests.length;
    await expect(evaluate(unstableInput)).rejects.toThrow("disabled after an inconclusive response");
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF rejects a probe increment that disagrees with the actual-plus-suffix increment", async () => {
    const suffix = `\n${"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!?\n".repeat(16)}`;
    const extendedState = `source${suffix}`;
    const transport = createClefTestTransport({
        ceiling: 4096,
        inputTokenOverridesByState: { [extendedState]: [2000, 2000] },
    });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });

    await expect(evaluate(input)).rejects.toThrow("padding increments must each be at least 32 tokens");
    const requestCount = transport.requests.length;
    await expect(evaluate(input)).rejects.toThrow("disabled after an inconclusive response");
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF runtime validation rejects malformed criteria before HTTP", async () => {
    const transport = createClefTestTransport();
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    const criteriaInput: DecisionInput = {
        state: "source",
        questions: {
            rule: {
                type: "noul",
                instructions: "Does the source satisfy the rule?",
                criteria: { true: "yes", false: "no" },
            },
        },
    };
    const criteria = criteriaInput.questions["rule"]?.criteria;
    if (criteria === undefined) throw new Error("Test fixture is missing criteria.");
    Object.defineProperty(criteria, "false", { value: 0 });

    await expect(evaluate(criteriaInput)).rejects.toThrow("Invalid Clef question criteria");
    expect(transport.requests).toHaveLength(0);
});

test("CLEF rejects instructions that are empty after trimming before HTTP", async () => {
    const transport = createClefTestTransport();
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    const invalidInput: DecisionInput = {
        ...input,
        questions: { rule: { type: "noul", instructions: " \t\n " } },
    };

    await expect(evaluate(invalidInput)).rejects.toThrow("Invalid Clef question");
    expect(transport.requests).toHaveLength(0);
});

test("CLEF rejects duplicate keys that decode to the same JSON key", async () => {
    const duplicate = '{"success":true,"errors":[],"messages":[],"result":{"model":"clef","m\\u006fdel":"clef","answers":{"q0":{"type":"noul","noul":0.5}},"usage":{"input_tokens":12,"output_tokens":0}}}';

    await expect(createProbeWithBody(duplicate)(input)).rejects.toThrow("duplicate JSON object keys");
});

test("CLEF rejects extra result and answer schema fields and mismatched models", async () => {
    const resultWithChoice = { ...validRawResult, choices: [] };
    const resultWithAnswerField = {
        ...validRawResult,
        answers: { q0: { type: "noul", noul: 0.5, confidence: 1 } },
    };
    const wrongModel = { ...validRawResult, model: "clef-flash" };
    const responses = [
        [resultWithChoice, "invalid result schema"],
        [resultWithAnswerField, "invalid answer schema"],
        [wrongModel, "invalid model"],
        [{ ...validRawResult, usage: { input_tokens: 0, output_tokens: 0 } }, "invalid token usage"],
    ] as const;

    for (const [result, message] of responses) {
        await expect(createProbeWithBody(successEnvelope(result))(input)).rejects.toThrow(message);
    }
});
