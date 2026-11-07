import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
    hashSystemOneRequest,
    SystemOneProviderError,
} from "@/src/adapters/providers/system-one/core.ts";
import type {
    SystemOneAnswer,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";
import {
    answers,
    answersForWire,
    bindingWithCapabilities,
    captureFetch,
    contextFor,
    makeRawResult,
    providerCases,
    request,
    successResponse,
    wrapResponse,
} from "@/test/system-one-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");

const createNoWaitProvider = (
    providerCase: (typeof providerCases)[number],
    fetch: Parameters<(typeof providerCases)[number]["createBoundProvider"]>[1],
) => {
    const source = providerCase.binding;
    const binding: SystemOneProviderModelBinding = bindingWithCapabilities(
        source,
        {
            ...source.capabilities,
            retry: {
                ...source.capabilities.retry,
                initialBackoffMs: 0,
                maxBackoffMs: 0,
            },
        },
    );
    return providerCase.createBoundProvider(binding, fetch);
};

test("Jev provider captures the global fetch at construction", () => {
    const script = `
import assert from "node:assert/strict";
const { SYSTEM_ONE_PROVIDER_MODEL_BINDINGS } = await import(${JSON.stringify(join(PROJECT_ROOT, "src", "adapters", "providers", "registry.ts"))});
const { createTypeSafeSystemOneProvider } = await import(${JSON.stringify(join(PROJECT_ROOT, "src", "adapters", "providers", "typesafe.ts"))});
const { contextFor, providerCases, request, successResponse } = await import(${JSON.stringify(join(PROJECT_ROOT, "test", "system-one-test-helpers.ts"))});
const jevCase = providerCases.find(({ providerId }) => providerId === "typesafe");
const jevBinding = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS.find(({ providerId, modelId }) => providerId === "typesafe" && modelId === "jev");
assert.ok(jevCase);
assert.ok(jevBinding);
const originalFetch = globalThis.fetch;
let constructionFetchCalls = 0;
let replacementFetchCalls = 0;
globalThis.fetch = Object.assign(async () => {
    constructionFetchCalls += 1;
    return successResponse(jevCase);
}, { preconnect: originalFetch.preconnect });
const provider = createTypeSafeSystemOneProvider({ apiKey: "typesafe-test-key", binding: jevBinding });
globalThis.fetch = Object.assign(async () => {
    replacementFetchCalls += 1;
    return successResponse(jevCase);
}, { preconnect: originalFetch.preconnect });
const result = await provider.evaluate(request, contextFor(jevCase));
assert.equal(result.providerId, "typesafe");
assert.equal(constructionFetchCalls, 1);
assert.equal(replacementFetchCalls, 0);
`;
    const result = spawnSync(
        process.execPath,
        ["--no-env-file", "-e", script],
        {
            cwd: PROJECT_ROOT,
            encoding: "utf8",
            env: {},
            timeout: 5_000,
        },
    );

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
});

test("Jev sends the complete multi-megabyte state through the injected HTTP transport", async () => {
    const providerCase = providerCases.find(
        ({ providerId, modelId }) =>
            providerId === "typesafe" && modelId === "jev",
    );
    if (providerCase === undefined)
        throw new Error("Missing Jev provider fixture.");

    const fullState = `source-start\n${"x".repeat(2 * 1024 * 1024)}\nsource-end`;
    const transport = captureFetch(() => successResponse(providerCase));
    const provider = providerCase.createProvider(transport.fetch);
    const result = await provider.evaluate(
        { ...request, state: fullState },
        contextFor(providerCase),
    );

    expect(result.providerId).toBe("typesafe");
    expect(transport.requests).toHaveLength(1);
    const body = transport.requests[0]?.init?.body;
    if (typeof body !== "string")
        throw new Error("Jev transport did not receive a serialized body.");
    expect(body.length).toBeGreaterThan(1_048_576);
    expect(JSON.parse(body).state).toBe(fullState);
});

test("Jev provider-side input-limit rejection remains an error with its attempt recorded", async () => {
    const providerCase = providerCases.find(
        ({ providerId, modelId }) =>
            providerId === "typesafe" && modelId === "jev",
    );
    if (providerCase === undefined)
        throw new Error("Missing Jev provider fixture.");
    const transport = captureFetch(
        () =>
            new Response(
                JSON.stringify({
                    detail: { error_type: "max_tokens_exceeded" },
                }),
                { status: 400 },
            ),
    );
    const provider = createNoWaitProvider(providerCase, transport.fetch);

    await expect(
        provider.evaluate(request, {
            ...contextFor(providerCase),
            usagePhase: "conformance",
        }),
    ).rejects.toMatchObject({
        name: "SystemOneInputLimitError",
        usage: [
            {
                phase: "conformance",
                attempt: 1,
                retry: false,
                outcome: "failed",
                httpStatus: 400,
            },
        ],
    });
    expect(transport.requests).toHaveLength(1);
});

const scoreRoundingResponse = (
    providerCase: (typeof providerCases)[number],
    reportedScore: number,
) => {
    const rawAnswers = Object.fromEntries(
        Object.entries(answersForWire(providerCase)).map(([id, answer]) => [
            id,
            answer.type === "score"
                ? {
                      ...answer,
                      score: reportedScore,
                      probabilities: {
                          "0": 0.0001,
                          "1": 0.1807,
                          "2": 0.8192,
                      },
                  }
                : answer,
        ]),
    );
    return new Response(
        wrapResponse(
            providerCase,
            makeRawResult(providerCase, JSON.stringify(rawAnswers)),
        ),
        { headers: { "content-type": "application/json" } },
    );
};

const invalidConfidenceAnswersFor = (
    wireAnswers: Record<string, SystemOneAnswer>,
    choiceId: string,
) =>
    JSON.stringify(
        Object.fromEntries(
            Object.entries(wireAnswers).map(([id, answer]) => [
                id,
                id === choiceId
                    ? {
                          type: "choice",
                          choice: "accept",
                          probabilities: { accept: 0.8, reject: 0.2 },
                          confidence: 1.1,
                      }
                    : answer,
            ]),
        ),
    );

const changedScoreAnswersFor = (
    wireAnswers: Record<string, SystemOneAnswer>,
    scoreId: string,
    change: (
        answer: Extract<SystemOneAnswer, { type: "score" }>,
    ) => Extract<SystemOneAnswer, { type: "score" }>,
) =>
    JSON.stringify(
        Object.fromEntries(
            Object.entries(wireAnswers).map(([id, answer]) => [
                id,
                id === scoreId && answer.type === "score"
                    ? change(answer)
                    : answer,
            ]),
        ),
    );

const wrapAnswers = (
    providerCase: (typeof providerCases)[number],
    rawAnswers: string,
) => wrapResponse(providerCase, makeRawResult(providerCase, rawAnswers));

const wrapRawResult = (
    providerCase: (typeof providerCases)[number],
    result: string,
) => wrapResponse(providerCase, result);

const malformedNumericAndDuplicateResponsesFor = (
    providerCase: (typeof providerCases)[number],
) => [
    wrapRawResult(
        providerCase,
        makeRawResult(providerCase).replace('"noul":0.91', '"noul":1e999'),
    ),
    wrapRawResult(
        providerCase,
        makeRawResult(providerCase).replace(
            '"noul":0.91',
            '"noul":0.4,"noul":0.5',
        ),
    ),
];

const malformedResponsesFor = (
    providerCase: (typeof providerCases)[number],
): string[] => {
    const wireAnswers = answersForWire(providerCase);
    const firstAnswer = Object.entries(wireAnswers)[0];
    if (firstAnswer === undefined)
        throw new Error("Missing System One answer fixture.");
    const missingAnswers = JSON.stringify(Object.fromEntries([firstAnswer]));
    const unknownAnswers = JSON.stringify({
        ...wireAnswers,
        unexpected: { type: "noul", noul: 0.2 },
    });
    const choiceId =
        providerCase.binding.questionIdStrategy === "preserve"
            ? "choice:behavior"
            : "q1";
    const invalidConfidence = invalidConfidenceAnswersFor(
        wireAnswers,
        choiceId,
    );
    const scoreId =
        providerCase.binding.questionIdStrategy === "preserve"
            ? "score:quality"
            : "q2";
    const invalidScoreLegend = changedScoreAnswersFor(
        wireAnswers,
        scoreId,
        (answer) => ({
            ...answer,
            legend: { ...answer.legend, "1": "not submitted" },
        }),
    );
    const invalidWeightedScore = changedScoreAnswersFor(
        wireAnswers,
        scoreId,
        (answer) => ({ ...answer, score: 1.25 }),
    );
    return [
        wrapAnswers(providerCase, missingAnswers),
        wrapAnswers(providerCase, unknownAnswers),
        wrapAnswers(providerCase, invalidConfidence),
        wrapAnswers(providerCase, invalidScoreLegend),
        wrapAnswers(providerCase, invalidWeightedScore),
        wrapRawResult(
            providerCase,
            makeRawResult(providerCase, JSON.stringify(answers), "wrong-model"),
        ),
        ...malformedNumericAndDuplicateResponsesFor(providerCase),
        "{malformed",
    ];
};

for (const providerCase of providerCases) {
    if (providerCase.providerId === "cloudflare") {
        test(`${providerCase.name} ${providerCase.modelId === "clef" ? "normalizes" : "does not inherit"} the three-decimal score normalization`, async () => {
            const transport = captureFetch(() =>
                scoreRoundingResponse(providerCase, 1.819),
            );
            const provider = createNoWaitProvider(
                providerCase,
                transport.fetch,
            );

            if (providerCase.modelId === "clef") {
                const result = await provider.evaluate(
                    request,
                    contextFor(providerCase),
                );
                const scoreAnswer = result.answers["score:quality"];
                expect(scoreAnswer).toMatchObject({
                    type: "score",
                    legend: { "0": "poor", "1": "adequate", "2": "strong" },
                    probabilities: {
                        "0": 0.0001,
                        "1": 0.1807,
                        "2": 0.8192,
                    },
                    confidence: 0.79,
                });
                if (scoreAnswer?.type !== "score")
                    throw new Error("Clef score answer was missing.");
                expect(scoreAnswer.score).toBeCloseTo(1.8191, 12);
            } else {
                await expect(
                    provider.evaluate(request, contextFor(providerCase)),
                ).rejects.toBeInstanceOf(SystemOneProviderError);
            }
            expect(transport.requests).toHaveLength(
                providerCase.modelId === "clef" ? 1 : 4,
            );
        });
    }

    if (providerCase.modelId === "clef") {
        const expectClefScoreRejection = async (reportedScore: number) => {
            const transport = captureFetch(() =>
                scoreRoundingResponse(providerCase, reportedScore),
            );
            const provider = createNoWaitProvider(
                providerCase,
                transport.fetch,
            );

            await expect(
                provider.evaluate(request, contextFor(providerCase)),
            ).rejects.toBeInstanceOf(SystemOneProviderError);
            expect(transport.requests).toHaveLength(4);
        };

        test("Clef rejects mismatches outside its three-decimal rounding bound", async () => {
            await expectClefScoreRejection(1.818);
        });
        test("Clef rejects nearby scores that are not its rounded weighted score", async () => {
            await expectClefScoreRejection(1.8192);
        });
    }

    test(`${providerCase.name} canonical provider normalizes every typed answer and provenance`, async () => {
        const transport = captureFetch(() => successResponse(providerCase));
        const provider = providerCase.createProvider(transport.fetch);

        const result = await provider.evaluate(
            request,
            contextFor(providerCase),
        );

        expect(result.providerId).toBe(providerCase.providerId);
        expect(result.modelId).toBe(providerCase.modelId);
        expect(result.requestedModel).toBe(providerCase.requestedModel);
        expect(result.reportedModel).toBe(providerCase.reportedModel);
        expect(result.capabilityVersion).toBe(
            providerCase.providerId === "custom-provider:fixture"
                ? "system-one-custom-capabilities-v1"
                : providerCase.providerId === "typesafe"
                  ? "system-one-capabilities-v2"
                  : "system-one-capabilities-v1",
        );
        expect(result.answers).toEqual(answers);
        expect(result.context.audit?.contextPlanIds).toEqual([
            "context-plan-2",
        ]);
        expect(result.context.audit?.obligationIds).toEqual(["obligation-4"]);
        expect(result.questionIds).toEqual(Object.keys(request.questions));
        expect(result.usage).toEqual([
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "succeeded",
                httpStatus: 200,
                usage: { unit: "tokens", input: 17, output: 5 },
            },
        ]);
        expect(result.hashes.request).toMatch(/^[a-f0-9]{64}$/u);
        expect(result.hashes.state).toMatch(/^[a-f0-9]{64}$/u);
        expect(result.hashes.questions).toMatch(/^[a-f0-9]{64}$/u);
        expect(transport.requests).toHaveLength(1);
        expect(transport.requests[0]?.url).toContain(
            providerCase.providerId === "cloudflare"
                ? `/ai/run/@cf/cloudflare/${providerCase.requestedModel}`
                : "/v1/systemone",
        );
        expect(String(transport.requests[0]?.init?.body)).toContain(
            providerCase.requestedModel,
        );
        const sentBody = JSON.parse(String(transport.requests[0]?.init?.body));
        expect(sentBody.state).toEqual(request.state);
        expect(Object.keys(sentBody.questions)).toEqual(
            providerCase.binding.questionIdStrategy === "preserve"
                ? Object.keys(request.questions)
                : ["q0", "q1", "q2"],
        );
    });

    test(`${providerCase.name} rejects malformed, duplicate-key and incomplete responses`, async () => {
        for (const body of malformedResponsesFor(providerCase)) {
            const transport = captureFetch(() => new Response(body));
            const provider = providerCase.createBoundProvider(
                providerCase.binding,
                transport.fetch,
            );
            const context = {
                ...contextFor(providerCase),
                usagePhase: "conformance" as const,
            };
            await expect(
                provider.evaluate(request, context),
            ).rejects.toMatchObject({
                usage: [{ phase: "conformance", attempt: 1, retry: false }],
            });
            expect(transport.requests).toHaveLength(1);
        }
    });

    test(`${providerCase.name} rejects empty choice and score instructions before HTTP`, async () => {
        const invalidRequests: SystemOneRequest[] = [
            {
                ...request,
                questions: {
                    ...request.questions,
                    "choice:behavior": {
                        type: "choice",
                        instructions: " \t ",
                        criteria: {
                            accept: "Preserves input",
                            reject: "Changes input",
                        },
                    },
                },
            },
            {
                ...request,
                questions: {
                    ...request.questions,
                    "score:quality": {
                        type: "score",
                        instructions: "",
                        criteria: ["poor", "adequate", "strong"],
                    },
                },
            },
        ];
        for (const invalidRequest of invalidRequests) {
            const transport = captureFetch(() => successResponse(providerCase));
            const provider = providerCase.createProvider(transport.fetch);
            await expect(
                provider.evaluate(invalidRequest, contextFor(providerCase)),
            ).rejects.toThrow("invalid or unsupported question type");
            expect(transport.requests).toHaveLength(0);
        }
    });
}

for (const providerCase of providerCases) {
    test(`${providerCase.name} adapter snapshots its binding at construction`, async () => {
        const registeredBinding = providerCase.binding;
        const binding: SystemOneProviderModelBinding =
            structuredClone(registeredBinding);
        const transport = captureFetch(() => successResponse(providerCase));
        const provider = providerCase.createBoundProvider(
            binding,
            transport.fetch,
        );

        binding.requestModel = "mutated-after-construction";
        binding.capabilities.maxInputBytes = 1;
        const result = await provider.evaluate(
            request,
            contextFor(providerCase),
        );
        const sentBody = JSON.parse(String(transport.requests[0]?.init?.body));

        expect(result.requestedModel).toBe(providerCase.requestedModel);
        expect(sentBody.model).toBe(providerCase.requestedModel);
        expect(transport.requests).toHaveLength(1);
    });

    test(`${providerCase.name} evaluation snapshots request and context before awaiting HTTP`, async () => {
        let finishResponse: (response: Response) => void = () => {};
        const pendingResponse = new Promise<Response>((resolve) => {
            finishResponse = resolve;
        });
        const transport = captureFetch(() => pendingResponse);
        const provider = providerCase.createProvider(transport.fetch);
        const mutableRequest: SystemOneRequest = structuredClone(request);
        const baseContext = contextFor(providerCase);
        const audit = baseContext.audit;
        if (audit === undefined)
            throw new Error("Missing audit identity fixture.");
        const contextPlanIds = [...audit.contextPlanIds];
        const mutableContext = {
            ...baseContext,
            audit: { ...audit, contextPlanIds },
        };
        const evaluation = provider.evaluate(mutableRequest, mutableContext);

        mutableRequest.state = "mutated after call";
        const choiceQuestion = Object.values(mutableRequest.questions).find(
            ({ type }) => type === "choice",
        );
        if (choiceQuestion === undefined)
            throw new Error("Missing choice question fixture.");
        choiceQuestion.instructions = "mutated after call";
        contextPlanIds[0] = "mutated context plan";
        const sentBody = JSON.parse(String(transport.requests[0]?.init?.body));
        const choiceWireId =
            providerCase.binding.questionIdStrategy === "preserve"
                ? "choice:behavior"
                : "q1";
        expect(sentBody.state).toEqual(request.state);
        expect(sentBody.questions[choiceWireId].instructions).toBe(
            "Choose the best description.",
        );

        finishResponse(successResponse(providerCase));
        const result = await evaluation;
        expect(result.hashes).toEqual(
            hashSystemOneRequest(request, providerCase.modelId),
        );
        expect(result.context.audit?.contextPlanIds).toEqual([
            "context-plan-2",
        ]);
    });
}
