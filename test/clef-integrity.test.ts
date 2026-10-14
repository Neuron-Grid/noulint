import { expect, test } from "bun:test";

import { InputLimitError, ProviderUsageError } from "@/src/review/decision.ts";
import {
    type ClefUsageDiagnosticsOutcome,
    checkClefInput,
    checkClefResponse,
    prepareClefInput,
} from "@/src/review/providers/clef/integrity.ts";
import {
    createClefProbe,
    createClefUsageDiagnostics,
} from "@/src/review/providers/cloudflare-clef.ts";
import type { DecisionInput, Fetch } from "@/src/type/review/request.ts";

import { createClefTestTransport } from "./clef-test-helpers.ts";
import { failureOf } from "./transport-test-helpers.ts";

const accountId = "0123456789abcdef0123456789abcdef";
const apiToken = "clef-integrity-fixture-token";
const input: DecisionInput = {
    state: "source",
    questions: {
        rule: {
            type: "noul",
            instructions: "Does the source satisfy the rule?",
        },
    },
};
const fixedUsageInput: DecisionInput = {
    state: "source",
    questions: { rule: { type: "noul", instructions: "123456789" } },
};

const usageDiagnosticOf = (outcome: ClefUsageDiagnosticsOutcome) => {
    if (outcome.kind !== "usage-diagnostic")
        throw new Error(`Invalid CLEF test input: ${outcome.message}`);
    return outcome;
};

const preparedClefInput = (value: DecisionInput) => {
    const prepared = checkClefInput(value, "clef");
    if (!prepared.ok) throw new Error(prepared.message);
    return prepared.value;
};

test("prepareClefInput preserves its prepared-value and invalid-input throw contract", () => {
    const prepared = prepareClefInput(input, "clef");
    expect(prepared).toEqual(preparedClefInput(input));
    expect(prepared).toHaveProperty("requestHash");
    expect(prepared).not.toHaveProperty("ok");

    const invalidInput: DecisionInput = {
        ...input,
        questions: { rule: { type: "noul", instructions: "  " } },
    };
    expect(() => prepareClefInput(invalidInput, "clef")).toThrow(
        "Invalid Clef question. No request was sent.",
    );
});

const createProbeWithBody = (body: string) =>
    createClefProbe({
        accountId,
        apiToken,
        fetch: async () => new Response(body, { status: 200 }),
    });

const successEnvelope = (result: unknown) =>
    JSON.stringify({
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

test("CLEF returns the actual answer only inside a not-proven usage diagnostic", async () => {
    const transport = createClefTestTransport({
        ceiling: 4096,
        answerByState: { source: 0.91 },
    });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });

    const result = usageDiagnosticOf(await evaluate(input));

    expect(result.kind).toBe("usage-diagnostic");
    expect(result.completeness).toBe("not-proven");
    expect(result.observedResult.answers).toEqual({ rule: { noul: 0.91 } });
    expect(result.observedResult.model).toBe("clef");
    expect(result).not.toHaveProperty("answers");
    expect(result).not.toHaveProperty("model");
    expect(result).not.toHaveProperty("usage");
    expect(result).not.toHaveProperty("evidence");
    expect(result.telemetry.hashes.sourceHash).toBe(
        "41cf6794ba4200b839c53531555f0f3998df4cbb01a4d5cb0b94e3ca5e23947d",
    );
    expect(result.telemetry.hashes.questionSetHash).toBe(
        "b75517c84cddc2fc268a0d9741085b97b4b2c29b6f259facb668baf07868a7a3",
    );
    expect(result.telemetry.hashes.requestHash).toBe(
        "ad34506423a76fdcb0994466c1f580a421799c7a61a07eea151a390fac9c55a8",
    );
    const usageAt = (stage: string) => {
        const sample = result.telemetry.usage.find(
            (observation) => observation.stage === stage,
        );
        if (
            sample === undefined ||
            !("inputTokens" in sample) ||
            !("outputTokens" in sample)
        ) {
            throw new Error(`Missing usage diagnostic stage: ${stage}`);
        }
        return {
            inputTokens: sample.inputTokens,
            outputTokens: sample.outputTokens,
        };
    };
    const baseline = usageAt("baseline-1");
    const actual = usageAt("actual-1");
    const probeOnly = usageAt("probe-only-1");
    const actualPlusProbe = usageAt("actual-plus-probe-1");
    const calibration = result.telemetry.usage.filter(({ stage }) =>
        stage.startsWith("calibration-padding-"),
    );
    const plateau = calibration
        .slice(-3)
        .map((sample) => ("inputTokens" in sample ? sample.inputTokens : null));
    expect(plateau).toEqual([4096, 4096, 4096]);
    expect(result.telemetry.observedCounterPlateau.inputTokens).toBe(4096);
    expect(
        result.telemetry.observedCounterPlateau.paddingLength,
    ).toBeGreaterThan(0);
    expect(usageAt("baseline-2")).toEqual(baseline);
    expect(usageAt("actual-2")).toEqual(actual);
    expect(usageAt("probe-only-2")).toEqual(probeOnly);
    expect(usageAt("actual-plus-probe-2")).toEqual(actualPlusProbe);
    expect(baseline.inputTokens).toBeLessThan(actual.inputTokens);
    expect(actual.inputTokens).toBeLessThan(actualPlusProbe.inputTokens);
    expect(actualPlusProbe.inputTokens).toBeLessThan(4096);
    expect(
        Math.abs(
            actualPlusProbe.inputTokens -
                actual.inputTokens -
                (probeOnly.inputTokens - baseline.inputTokens),
        ),
    ).toBeLessThanOrEqual(3);
    expect(usageAt("actual-final")).toEqual(actual);
    expect(
        transport.requests.filter(({ body }) => body.state === "source"),
    ).toHaveLength(3);
    expect(
        transport.requests.filter(({ body }) =>
            body.state.startsWith("source\n"),
        ),
    ).toHaveLength(2);
});

test("CLEF rechecks a cached usage plateau with fresh diagnostic samples", async () => {
    const transport = createClefTestTransport({ ceiling: 256_000 });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    await evaluate(input);
    const paddingPrefix = "0 ".repeat(32);
    const plateauPaddingLength = Math.max(
        ...transport.requests
            .map(({ body }) => body.state)
            .filter((state) => state.startsWith(paddingPrefix))
            .map((state) => state.length),
    );
    const requestCountBeforeCacheHit = transport.requests.length;

    const result = usageDiagnosticOf(await evaluate(input));

    const cachedProbeRequests = transport.requests
        .slice(requestCountBeforeCacheHit)
        .filter(({ body }) => body.state.startsWith(paddingPrefix));
    expect(plateauPaddingLength).toBe(270_336);
    expect(cachedProbeRequests.map(({ body }) => body.state.length)).toEqual([
        274_432, 278_528,
    ]);
    expect(cachedProbeRequests).toHaveLength(2);
    expect(
        result.telemetry.usage
            .map(({ stage }) => stage)
            .filter((stage) => stage.startsWith("plateau-recheck-")),
    ).toEqual(["plateau-recheck-1", "plateau-recheck-2"]);
    expect(
        result.telemetry.usage.some(({ stage }) =>
            stage.startsWith("calibration-padding-"),
        ),
    ).toBe(false);
    const actual = result.telemetry.usage.find(
        (sample) => sample.stage === "actual-1",
    );
    if (
        actual === undefined ||
        !("inputTokens" in actual) ||
        !("outputTokens" in actual)
    ) {
        throw new Error("Missing actual usage diagnostic sample.");
    }
    expect(result.completeness).toBe("not-proven");
    expect(actual.inputTokens).toBeGreaterThan(0);
});

test("CLEF shares one pending calibration across concurrent same-question evaluations", async () => {
    const transport = createClefTestTransport({ ceiling: 4096 });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });

    const results = (await Promise.all([evaluate(input), evaluate(input)])).map(
        usageDiagnosticOf,
    );
    const calibrationCounts = results
        .map(
            ({ telemetry }) =>
                telemetry.usage.filter(({ stage }) =>
                    stage.startsWith("calibration-padding-"),
                ).length,
        )
        .toSorted((left, right) => left - right);
    const recheckCount = results.flatMap(({ telemetry }) =>
        telemetry.usage.filter(({ stage }) =>
            stage.startsWith("plateau-recheck-"),
        ),
    ).length;

    expect(calibrationCounts[0]).toBe(0);
    expect(calibrationCounts[1]).toBeGreaterThan(0);
    expect(recheckCount).toBe(2);
    expect(
        results.every(({ completeness }) => completeness === "not-proven"),
    ).toBe(true);
});

test("CLEF shares an inconclusive pending calibration and retains each attempt once", async () => {
    const transport = createClefTestTransport({ ceiling: 100 });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });

    const outcomes = await Promise.all([evaluate(input), evaluate(input)]);
    expect(outcomes.map(({ kind }) => kind)).toEqual([
        "inconclusive",
        "inconclusive",
    ]);
    const inconclusive = outcomes.filter(
        (outcome) => outcome.kind === "inconclusive",
    );
    expect(inconclusive).toHaveLength(2);
    expect(inconclusive[0]?.message).toContain(
        "usage plateau was not observed",
    );
    expect(inconclusive[1]?.message).toContain(
        "usage plateau was not observed",
    );
    expect(
        inconclusive.reduce(
            (count, outcome) => count + outcome.usage.length,
            0,
        ),
    ).toBe(transport.requests.length);
    const calibrationSamples = inconclusive.flatMap(({ usage }) =>
        usage.filter(({ stage }) => stage.startsWith("calibration-padding-")),
    );
    expect(calibrationSamples.length).toBeGreaterThan(0);
    expect(
        inconclusive.filter(({ usage }) =>
            usage.some(({ stage }) => stage.startsWith("calibration-padding-")),
        ),
    ).toHaveLength(1);

    const requestCount = transport.requests.length;
    const disabled = await evaluate(input);
    expect(disabled.kind).toBe("inconclusive");
    if (disabled.kind !== "inconclusive")
        throw new Error("Expected disabled diagnostic outcome.");
    expect(disabled.message).toContain(
        "disabled after an inconclusive measurement",
    );
    expect(disabled.usage).toEqual([]);
    expect(transport.requests).toHaveLength(requestCount);
});

// Independent synthetic usage-counter plateaus, not live model-limit measurements.
for (const { model, ceiling } of [
    { model: "clef", ceiling: 250_000 },
    { model: "clef-flash", ceiling: 256_000 },
] as const) {
    test(`${model} refines a synthetic counter plateau before the 330 kB body guard`, async () => {
        const transport = createClefTestTransport({ ceiling });
        const guardedBodies: number[] = [];
        const fetch: Fetch = async (url, init) => {
            const response = await transport.fetch(url, init);
            const bodyBytes = new TextEncoder().encode(
                String(init?.body),
            ).byteLength;
            if (bodyBytes <= 330_000) return response;
            guardedBodies.push(bodyBytes);
            return Response.json(
                {
                    success: false,
                    errors: [{ code: 3006, message: "synthetic body guard" }],
                    messages: [],
                },
                { status: 413 },
            );
        };
        const evaluate = createClefUsageDiagnostics({
            accountId,
            apiToken,
            model,
            fetch,
        });

        const result = usageDiagnosticOf(await evaluate(fixedUsageInput));
        const calibration = result.telemetry.usage.filter(({ stage }) =>
            stage.startsWith("calibration-padding-"),
        );
        const paddingRequests = transport.requests.filter(({ body }) =>
            body.state.startsWith("0 ".repeat(32)),
        );
        const paddingLengths = paddingRequests.map(
            ({ body }) => body.state.length,
        );
        const usageAtPaddingLength = (length: number) => {
            const request = paddingRequests.find(
                ({ body }) => body.state.length === length,
            );
            if (request === undefined)
                throw new Error(
                    `Missing padding request at ${length} characters.`,
                );
            return request.usage.input_tokens;
        };

        expect(paddingRequests[0]?.body.state).toBe("0 ".repeat(32));
        expect(calibration[0]?.inputTokens).toBe(213);
        expect([65536, 131072, 262144].map(usageAtPaddingLength)).toEqual([
            65685,
            131221,
            ceiling,
        ]);
        expect(
            calibration.slice(-3).map(({ inputTokens }) => inputTokens),
        ).toEqual([ceiling, ceiling, ceiling]);
        expect(paddingLengths.slice(-3)).toEqual([262_144, 266_240, 270_336]);
        expect(
            Math.max(
                ...transport.requests.map(
                    ({ init }) =>
                        new TextEncoder().encode(String(init?.body)).byteLength,
                ),
            ),
        ).toBeLessThan(330_000);
        expect(guardedBodies).toEqual([]);
        expect(result.kind).toBe("usage-diagnostic");
        expect(result.completeness).toBe("not-proven");
        expect(result.telemetry.observedCounterPlateau.inputTokens).toBe(
            ceiling,
        );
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
        /** Captured tokens for a state length; calibration padding grows until the counter ceiling. */
        const offlineInputTokens = (state: string) => {
            const tokens =
                observedTokens.get(state.length) ??
                (state.startsWith("0 ")
                    ? Math.min(4096, 149 + state.length)
                    : undefined);
            if (tokens === undefined)
                throw new Error(
                    `No offline usage fixture for state length ${state.length}.`,
                );
            return tokens;
        };
        const fetch: Fetch = async (url, init) => {
            await transport.fetch(url, init);
            const captured = transport.requests.at(-1);
            if (captured === undefined)
                throw new Error("Missing synthetic CLEF request.");
            const { body } = captured;
            const occurrence =
                transport.requests.filter(
                    (request) => request.body.state === body.state,
                ).length - 1;
            const inputTokens = offlineInputTokens(body.state);
            const probability =
                observedProbabilities.get(body.state)?.[occurrence] ?? 0.5;
            return Response.json({
                success: true,
                errors: [],
                messages: [],
                result: {
                    model: body.model,
                    answers: Object.fromEntries(
                        Object.keys(body.questions).map((id) => [
                            id,
                            { type: "noul", noul: probability },
                        ]),
                    ),
                    usage: {
                        input_tokens: inputTokens,
                        output_tokens: occurrence + 1,
                    },
                },
            });
        };
        const evaluate = createClefUsageDiagnostics({
            accountId,
            apiToken,
            model,
            fetch,
        });
        const makeObservedInput = (state: string): DecisionInput => ({
            ...fixedUsageInput,
            state,
        });
        const shortResult = usageDiagnosticOf(
            await evaluate(makeObservedInput(shortState)),
        );
        const mediumResult = usageDiagnosticOf(
            await evaluate(makeObservedInput(mediumState)),
        );
        const sampleAt = (result: typeof shortResult, stage: string) => {
            const sample = result.telemetry.usage.find(
                (observation) => observation.stage === stage,
            );
            if (
                sample === undefined ||
                !("inputTokens" in sample) ||
                !("outputTokens" in sample)
            ) {
                throw new Error(`Missing usage diagnostic sample: ${stage}`);
            }
            return {
                inputTokens: sample.inputTokens,
                outputTokens: sample.outputTokens,
            };
        };

        expect(sampleAt(shortResult, "baseline-1").inputTokens).toBe(149);
        expect(sampleAt(shortResult, "actual-1").inputTokens).toBe(168);
        expect(sampleAt(shortResult, "probe-only-1").inputTokens).toBe(374);
        expect(sampleAt(shortResult, "actual-plus-probe-1").inputTokens).toBe(
            392,
        );
        expect(sampleAt(mediumResult, "actual-1").inputTokens).toBe(1669);
        expect(sampleAt(mediumResult, "probe-only-1").inputTokens).toBe(374);
        expect(sampleAt(mediumResult, "actual-plus-probe-1").inputTokens).toBe(
            1893,
        );
        expect(
            ["actual-1", "actual-2", "actual-final"].map(
                (stage) => sampleAt(shortResult, stage).inputTokens,
            ),
        ).toEqual([168, 168, 168]);
        expect(
            ["actual-1", "actual-2", "actual-final"].map(
                (stage) => sampleAt(shortResult, stage).outputTokens,
            ),
        ).toEqual([1, 2, 3]);
        expect(shortResult.kind).toBe("usage-diagnostic");
        expect(shortResult.completeness).toBe("not-proven");
        expect(shortResult.observedResult.answers).toEqual({
            rule: { noul: 0.21 },
        });
        expect(sampleAt(shortResult, "actual-1")).toEqual({
            inputTokens: 168,
            outputTokens: 1,
        });
    });
}

test("CLEF treats synthetic-probe HTTP 413 as generic diagnostic failure and retains prior usage", async () => {
    const transport = createClefTestTransport({ ceiling: 4096 });
    const paddingPrefix = "0 ".repeat(32);
    const fetch: Fetch = async (url, init) => {
        const response = await transport.fetch(url, init);
        const captured = transport.requests.at(-1);
        if (captured?.body.state.startsWith(paddingPrefix)) {
            return Response.json(
                {
                    success: false,
                    errors: [
                        { code: 5021, message: "synthetic context estimate" },
                    ],
                    messages: [],
                },
                { status: 413 },
            );
        }
        return response;
    };
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        model: "clef",
        fetch,
    });
    const failure = await failureOf(evaluate(input));
    expect(failure).toBeInstanceOf(ProviderUsageError);
    expect(failure).not.toBeInstanceOf(InputLimitError);
    if (failure instanceof ProviderUsageError) {
        expect(failure.message).toContain(
            "synthetic usage probe received HTTP 413",
        );
        expect(failure.usage).toEqual([
            { stage: "actual-1", inputTokens: 179, outputTokens: 1 },
            { stage: "baseline-1", inputTokens: 173, outputTokens: 1 },
            { stage: "baseline-2", inputTokens: 173, outputTokens: 1 },
            { stage: "calibration-padding-1", status: 413 },
        ]);
    }
    const requestCount = transport.requests.length;
    const disabled = await evaluate(input);
    expect(disabled.kind).toBe("inconclusive");
    if (disabled.kind !== "inconclusive")
        throw new Error("Expected disabled diagnostic outcome.");
    expect(disabled.message).toContain(
        "disabled after an inconclusive measurement",
    );
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF reports a changed baseline as inconclusive when reusing calibration", async () => {
    const transport = createClefTestTransport({
        ceiling: 4096,
        inputTokenAdjustmentsByState: { "": [0, 0, 0, 1, 1] },
    });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    await evaluate(input);

    const outcome = await evaluate(input);
    expect(outcome.kind).toBe("inconclusive");
    if (outcome.kind !== "inconclusive")
        throw new Error("Expected explicit inconclusive outcome.");
    expect(outcome.message).toContain("baseline changed since calibration");
    expect(outcome.usage).toHaveLength(3);
});

test("CLEF reports a changed cached plateau and disables the evaluator", async () => {
    const transport = createClefTestTransport({ ceiling: 4096 });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    await evaluate(input);
    transport.setCeiling(2048);

    const outcome = await evaluate(input);
    expect(outcome.kind).toBe("inconclusive");
    if (outcome.kind !== "inconclusive")
        throw new Error("Expected explicit inconclusive outcome.");
    expect(outcome.message).toContain("usage plateau changed");
    expect(outcome.usage).toHaveLength(4);
    const requestCount = transport.requests.length;
    const disabled = await evaluate(input);
    expect(disabled.kind).toBe("inconclusive");
    if (disabled.kind !== "inconclusive")
        throw new Error("Expected disabled diagnostic outcome.");
    expect(disabled.message).toContain(
        "disabled after an inconclusive measurement",
    );
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF reports a plateau without two unsaturated growth steps as inconclusive", async () => {
    const transport = createClefTestTransport({ ceiling: 200 });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });

    const outcome = await evaluate(input);
    expect(outcome.kind).toBe("inconclusive");
    if (outcome.kind !== "inconclusive")
        throw new Error("Expected explicit inconclusive outcome.");
    expect(outcome.message).toContain(
        "fewer than two distinct unsaturated growth steps",
    );
    expect(outcome.usage.length).toBeGreaterThan(0);
    expect(outcome.usage.length).toBeLessThanOrEqual(29);
});

test("CLEF reports padding increments below the 32-token minimum as inconclusive", async () => {
    const transport = createClefTestTransport({
        ceiling: 4096,
        stateCharactersPerToken: 33,
    });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    const sufficientlyLongInput = { ...input, state: "x".repeat(33) };

    const outcome = await evaluate(sufficientlyLongInput);
    expect(outcome.kind).toBe("inconclusive");
    if (outcome.kind !== "inconclusive")
        throw new Error("Expected explicit inconclusive outcome.");
    expect(outcome.message).toContain(
        "padding increments do not match the usage diagnostic boundary",
    );
    expect(outcome.usage).toHaveLength(transport.requests.length);
});

for (const scenario of [
    { name: "baseline", state: "", message: "baseline across evaluation" },
    { name: "actual", state: "source", message: "actual across evaluation" },
]) {
    test(`CLEF reports closing ${scenario.name} usage drift as inconclusive`, async () => {
        const transport = createClefTestTransport({
            ceiling: 4096,
            inputTokenAdjustmentsByState: { [scenario.state]: [0, 0, 1] },
        });
        const evaluate = createClefUsageDiagnostics({
            accountId,
            apiToken,
            fetch: transport.fetch,
        });

        const outcome = await evaluate(input);
        expect(outcome.kind).toBe("inconclusive");
        if (outcome.kind !== "inconclusive")
            throw new Error("Expected explicit inconclusive outcome.");
        expect(outcome.message).toContain(scenario.message);
        expect(outcome.usage).toHaveLength(transport.requests.length);
    });
}

test("CLEF returns counter-plateau saturation as inconclusive", async () => {
    const transport = createClefTestTransport({ ceiling: 1024 });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    const outcome = await evaluate(input);
    expect(outcome.kind).toBe("inconclusive");
    if (outcome.kind !== "inconclusive")
        throw new Error("Expected explicit inconclusive outcome.");
    expect(outcome.message).toContain(
        "usage diagnostic saturated at the observed counter plateau",
    );
    expect(outcome.usage).toHaveLength(transport.requests.length);
});

test("CLEF returns attempts when bounded diagnostics cannot establish a plateau", async () => {
    const transport = createClefTestTransport({ ceiling: 100 });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    const outcome = await evaluate(input);
    expect(outcome.kind).toBe("inconclusive");
    if (outcome.kind !== "inconclusive")
        throw new Error("Expected explicit inconclusive outcome.");
    expect(outcome.message).toContain("usage plateau was not observed");
    expect(outcome.usage.length).toBeGreaterThan(0);
    expect(outcome.usage).toHaveLength(transport.requests.length);
    expect(transport.requests.length).toBeLessThanOrEqual(29);
    expect(
        transport.requests.every(
            ({ init }) =>
                new TextEncoder().encode(String(init?.body)).byteLength <=
                13 * 1024 * 1024,
        ),
    ).toBe(true);
    const requestCount = transport.requests.length;
    const disabled = await evaluate(input);
    expect(disabled.kind).toBe("inconclusive");
    if (disabled.kind !== "inconclusive")
        throw new Error("Expected disabled diagnostic outcome.");
    expect(disabled.message).toContain(
        "disabled after an inconclusive measurement",
    );
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF disables this evaluator after unstable actual usage", async () => {
    const state = "unstable-source";
    const transport = createClefTestTransport({
        ceiling: 4096,
        inputTokenOverridesByState: { [state]: [200, 201] },
    });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    const unstableInput = { ...input, state };

    const outcome = await evaluate(unstableInput);
    expect(outcome.kind).toBe("inconclusive");
    if (outcome.kind !== "inconclusive")
        throw new Error("Expected explicit inconclusive outcome.");
    expect(outcome.message).toContain("actual usage was unstable");
    expect(outcome.usage).toHaveLength(transport.requests.length);
    const requestCount = transport.requests.length;
    const disabled = await evaluate(unstableInput);
    expect(disabled.kind).toBe("inconclusive");
    if (disabled.kind !== "inconclusive")
        throw new Error("Expected disabled diagnostic outcome.");
    expect(disabled.message).toContain(
        "disabled after an inconclusive measurement",
    );
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF reports a mismatched probe increment as inconclusive", async () => {
    const suffix = `\n${"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!?\n".repeat(16)}`;
    const extendedState = `source${suffix}`;
    const transport = createClefTestTransport({
        ceiling: 4096,
        inputTokenOverridesByState: { [extendedState]: [2000, 2000] },
    });
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });

    const outcome = await evaluate(input);
    expect(outcome.kind).toBe("inconclusive");
    if (outcome.kind !== "inconclusive")
        throw new Error("Expected explicit inconclusive outcome.");
    expect(outcome.message).toContain(
        "padding increments do not match the usage diagnostic boundary",
    );
    expect(outcome.usage).toHaveLength(transport.requests.length);
    const requestCount = transport.requests.length;
    const disabled = await evaluate(input);
    expect(disabled.kind).toBe("inconclusive");
    if (disabled.kind !== "inconclusive")
        throw new Error("Expected disabled diagnostic outcome.");
    expect(disabled.message).toContain(
        "disabled after an inconclusive measurement",
    );
    expect(transport.requests).toHaveLength(requestCount);
});

test("CLEF runtime validation rejects malformed criteria before HTTP", async () => {
    const transport = createClefTestTransport();
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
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
    if (criteria === undefined)
        throw new Error("Test fixture is missing criteria.");
    Object.defineProperty(criteria, "false", { value: 0 });

    expect(await evaluate(criteriaInput)).toEqual({
        kind: "invalid-input",
        completeness: "not-proven",
        message: "Invalid Clef question criteria. No request was sent.",
    });
    expect(transport.requests).toHaveLength(0);
});

test("CLEF rejects accessor-backed input without invoking the getter", async () => {
    const transport = createClefTestTransport();
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    const question = input.questions["rule"];
    if (question === undefined)
        throw new Error("Test fixture is missing its question.");
    let getterCalls = 0;
    const accessorQuestion = Object.defineProperty(
        { ...question },
        "instructions",
        {
            get() {
                getterCalls += 1;
                return question.instructions;
            },
        },
    );
    const invalidInput: DecisionInput = {
        state: "source",
        questions: { rule: accessorQuestion },
    };

    expect(await evaluate(invalidInput)).toEqual({
        kind: "invalid-input",
        completeness: "not-proven",
        message: "Invalid Clef input. No request was sent.",
    });
    expect(getterCalls).toBe(0);
    expect(transport.requests).toHaveLength(0);
});

test("CLEF hashes and prepares one descriptor-captured input snapshot", () => {
    let stateGets = 0;
    const proxyInput = new Proxy(input, {
        get(target, key, receiver) {
            if (key === "state") {
                stateGets += 1;
                return "changed after validation";
            }
            return Reflect.get(target, key, receiver);
        },
    });

    const prepared = preparedClefInput(proxyInput);

    expect(prepared.state).toBe("source");
    expect(prepared.sourceHash).toBe(
        "41cf6794ba4200b839c53531555f0f3998df4cbb01a4d5cb0b94e3ca5e23947d",
    );
    expect(prepared.requestHash).toBe(
        "ad34506423a76fdcb0994466c1f580a421799c7a61a07eea151a390fac9c55a8",
    );
    expect(prepared.ids).toEqual([{ internal: "rule", wire: "q0" }]);
    expect(stateGets).toBe(0);
});

test("CLEF preserves null-prototype state key order in the request hash", () => {
    const state = Object.setPrototypeOf({ b: 2, a: 1 }, null);
    const inputWithNullPrototypeState: DecisionInput = {
        state,
        questions: input.questions,
    };

    const prepared = preparedClefInput(inputWithNullPrototypeState);

    expect(prepared.requestHash).toBe(
        "c0fde95d23fcf046fefba8d8873cc14d1162ba099c17805e9c70456ac541c98b",
    );
});

test("CLEF rejects instructions that are empty after trimming before HTTP", async () => {
    const transport = createClefTestTransport();
    const evaluate = createClefUsageDiagnostics({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    const invalidInput: DecisionInput = {
        ...input,
        questions: { rule: { type: "noul", instructions: " \t\n " } },
    };

    const result = await evaluate(invalidInput);
    expect(result.kind).toBe("invalid-input");
    if (result.kind !== "invalid-input")
        throw new Error("Expected explicit invalid-input outcome.");
    expect(result.message).toBe("Invalid Clef question. No request was sent.");
    expect(transport.requests).toHaveLength(0);
});

test("CLEF probe converts typed input failure to rejection before HTTP", async () => {
    const transport = createClefTestTransport();
    const probe = createClefProbe({
        accountId,
        apiToken,
        fetch: transport.fetch,
    });
    const invalidInput: DecisionInput = {
        ...input,
        questions: { rule: { type: "noul", instructions: "  " } },
    };

    await expect(probe(invalidInput)).rejects.toThrow(
        "Invalid Clef question. No request was sent.",
    );
    expect(transport.requests).toHaveLength(0);
});

test("CLEF rejects duplicate keys that decode to the same JSON key", async () => {
    const duplicate =
        '{"success":true,"errors":[],"messages":[],"result":{"model":"clef","m\\u006fdel":"clef","answers":{"q0":{"type":"noul","noul":0.5}},"usage":{"input_tokens":12,"output_tokens":0}}}';

    await expect(createProbeWithBody(duplicate)(input)).rejects.toThrow(
        "duplicate JSON object keys",
    );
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
        [
            { ...validRawResult, usage: { input_tokens: 0, output_tokens: 0 } },
            "invalid token usage",
        ],
    ] as const;

    for (const [result, message] of responses) {
        await expect(
            createProbeWithBody(successEnvelope(result))(input),
        ).rejects.toThrow(message);
    }
});

test("Clef response checks return the first invalid part as data", () => {
    const body = (result: Record<string, unknown>) =>
        JSON.stringify({ success: true, errors: [], messages: [], result });
    const result = {
        model: "clef",
        answers: { q0: { type: "noul", noul: 0.5 } },
        usage: { input_tokens: 3, output_tokens: 0 },
    };

    expect(checkClefResponse(body(result), "clef", ["q0"])).toEqual({
        ok: true,
        result: {
            answers: { q0: { noul: 0.5 } },
            model: "clef",
            usage: { input_tokens: 3, output_tokens: 0 },
        },
    });
    expect(
        checkClefResponse('{"success":true,"success":true}', "clef", ["q0"]),
    ).toEqual({
        ok: false,
        reason: "Cloudflare returned duplicate JSON object keys. Raw response details are omitted.",
    });
    // The model is checked before the answers.
    expect(
        checkClefResponse(
            body({ ...result, model: "clef-flash", answers: {} }),
            "clef",
            ["q0"],
        ),
    ).toEqual({
        ok: false,
        reason: "Cloudflare returned an invalid model. Raw response details are omitted.",
    });
    expect(
        checkClefResponse(
            body({ ...result, usage: { input_tokens: 0, output_tokens: 0 } }),
            "clef",
            ["q0"],
        ),
    ).toEqual({
        ok: false,
        reason: "Cloudflare returned invalid token usage. Raw response details are omitted.",
    });
});
