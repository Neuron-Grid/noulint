import { expect, test } from "bun:test";

import { InputLimitError } from "@/src/review/decision.ts";
import { createClefEvaluator, createClefProbe } from "@/src/review/providers/cloudflare-clef.ts";
import type { DecisionInput } from "@/src/type/review/request.ts";

import { createClefTestTransport } from "./clef-test-helpers.ts";

const accountId = "0123456789abcdef0123456789abcdef";
const apiToken = "clef-integrity-fixture-token";
const input: DecisionInput = {
    state: "source",
    questions: { rule: { type: "noul", instructions: "Does the source satisfy the rule?" } },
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
        method: "cloudflare-clef-usage-plateau-v1",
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
    const transport = createClefTestTransport({ ceiling: 4096 });
    const evaluate = createClefEvaluator({ accountId, apiToken, fetch: transport.fetch });
    await evaluate(input);
    const paddingPrefix = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!\n";
    const plateauPaddingLength = Math.max(...transport.requests
        .map(({ body }) => body.state)
        .filter((state) => state.startsWith(paddingPrefix))
        .map((state) => state.length));
    const requestCountBeforeCacheHit = transport.requests.length;

    const result = await evaluate(input);

    const cachedProbeRequests = transport.requests.slice(requestCountBeforeCacheHit)
        .filter(({ body }) => body.state.startsWith(paddingPrefix));
    expect(cachedProbeRequests).toHaveLength(2);
    expect(cachedProbeRequests[0]?.body.state.length).toBeGreaterThan(plateauPaddingLength);
    expect(cachedProbeRequests[1]?.body.state.length).toBeGreaterThan(cachedProbeRequests[0]?.body.state.length ?? 0);
    expect(result.evidence.usage.map(({ stage }) => stage).filter((stage) => stage.startsWith("ceiling-recheck-")))
        .toEqual(["ceiling-recheck-1", "ceiling-recheck-2"]);
    expect(result.evidence.usage.some(({ stage }) => stage.startsWith("calibration-padding-"))).toBe(false);
    const actual = result.evidence.usage.find(({ stage }) => stage === "actual-1");
    if (actual === undefined) throw new Error("Missing actual usage evidence.");
    expect(result.usage).toEqual({ input_tokens: actual.inputTokens, output_tokens: actual.outputTokens });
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
