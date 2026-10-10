import { expect, test } from "bun:test";

import {
    getModelCapabilities,
    summarizeSystemOneUsage,
} from "@/src/review/capabilities.ts";
import {
    createSystemOneProvider,
    resolveSystemOneBinding,
    resolveSystemOneSelection,
    SYSTEM_ONE_MODEL_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_MODEL_BINDINGS,
} from "@/src/review/provider-registry.ts";
import { createCloudflareSystemOneProvider } from "@/src/review/providers/cloudflare-clef.ts";
import {
    hashSystemOneRequest,
    SystemOneInputLimitError,
    SystemOneProviderError,
    SystemOneReadinessError,
    validateSystemOneRequest,
} from "@/src/review/providers/system-one/core.ts";
import { createTypeSafeSystemOneProvider } from "@/src/review/providers/typesafe.ts";
import type { Fetch } from "@/src/type/review/request.ts";
import type {
    SystemOneAnswer,
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProvider,
    SystemOneProviderModelBinding,
    SystemOneRequest,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";

type ProviderCase = {
    name: string;
    providerId: "typesafe" | "cloudflare";
    modelId: SystemOneModelId;
    requestedModel: string;
    createProvider: (fetch: Fetch) => SystemOneProvider;
    createBoundProvider: (
        binding: SystemOneProviderModelBinding,
        fetch: Fetch,
    ) => SystemOneProvider;
};

const providerCases: readonly ProviderCase[] = [
    {
        name: "Jev",
        providerId: "typesafe",
        modelId: "jev",
        requestedModel: "jev-1.13.0",
        createProvider: (fetch) =>
            createSystemOneProvider({
                provider: { name: "typesafe", apiKey: "typesafe-test-key" },
                fetch,
            }),
        createBoundProvider: (binding, fetch) =>
            createTypeSafeSystemOneProvider({
                apiKey: "typesafe-test-key",
                binding,
                fetch,
            }),
    },
    {
        name: "Clef",
        providerId: "cloudflare",
        modelId: "clef",
        requestedModel: "clef",
        createProvider: (fetch) =>
            createSystemOneProvider({
                provider: {
                    name: "cloudflare",
                    accountId: "0123456789abcdef0123456789abcdef",
                    apiToken: "cloudflare-test-token",
                    model: "clef",
                },
                fetch,
            }),
        createBoundProvider: (binding, fetch) =>
            createCloudflareSystemOneProvider({
                accountId: "0123456789abcdef0123456789abcdef",
                apiToken: "cloudflare-test-token",
                model: "clef",
                binding,
                fetch,
            }),
    },
    {
        name: "Clef Flash",
        providerId: "cloudflare",
        modelId: "clef-flash",
        requestedModel: "clef-flash",
        createProvider: (fetch) =>
            createSystemOneProvider({
                provider: {
                    name: "cloudflare",
                    accountId: "0123456789abcdef0123456789abcdef",
                    apiToken: "cloudflare-test-token",
                    model: "clef-flash",
                },
                fetch,
            }),
        createBoundProvider: (binding, fetch) =>
            createCloudflareSystemOneProvider({
                accountId: "0123456789abcdef0123456789abcdef",
                apiToken: "cloudflare-test-token",
                model: "clef-flash",
                binding,
                fetch,
            }),
    },
];

const request: SystemOneRequest = {
    state: {
        source: "export const example = (value: string) => `Δ:${value}`;",
        language: "typescript",
        metadata: { review: "sample" },
    },
    questions: {
        "rule:unicode-Δ": {
            type: "noul",
            instructions: "Does the function preserve its input?",
            criteria: { true: "Yes", false: "No" },
        },
        "choice:behavior": {
            type: "choice",
            instructions: "Choose the best description.",
            criteria: { accept: "Preserves input", reject: "Changes input" },
        },
        "score:quality": {
            type: "score",
            instructions: "Score the implementation.",
            criteria: ["poor", "adequate", "strong"],
        },
    },
};

const answers: Record<string, SystemOneAnswer> = {
    "rule:unicode-Δ": { type: "noul", noul: 0.91 },
    "choice:behavior": {
        type: "choice",
        choice: "accept",
        probabilities: { accept: 0.8, reject: 0.2 },
        confidence: 0.84,
    },
    "score:quality": {
        type: "score",
        score: 1,
        legend: { "0": "poor", "1": "adequate", "2": "strong" },
        probabilities: { "0": 0.1, "1": 0.8, "2": 0.1 },
        confidence: 0.79,
    },
};

const contextFor = (
    providerCase: ProviderCase,
    experimentalOptIn = true,
): SystemOneEvaluationContext => ({
    evaluationId: "system-one-test-evaluation",
    modelId: providerCase.modelId,
    ...(providerCase.providerId === "cloudflare" ? { experimentalOptIn } : {}),
    audit: {
        planId: "plan-17",
        snapshotHash: "snapshot-hash",
        ruleManifestHash: "rule-manifest-hash",
        scopeId: "scope-3",
        contextPlanIds: ["context-plan-2"],
        obligationIds: ["obligation-4"],
    },
});

const answersForWire = (providerCase: ProviderCase) => {
    if (providerCase.providerId === "typesafe") return answers;
    const entries = new Map<string, SystemOneAnswer>();
    const answerValues = Object.values(answers);
    for (const [index, answer] of answerValues.entries())
        entries.set(`q${index}`, answer);
    return Object.fromEntries(entries);
};

const makeRawResult = (
    providerCase: ProviderCase,
    rawAnswers = JSON.stringify(answersForWire(providerCase)),
    model = providerCase.requestedModel,
) =>
    `{"model":${JSON.stringify(model)},"answers":${rawAnswers},"usage":{"input_tokens":17,"output_tokens":5}}`;

const wrapResponse = (providerCase: ProviderCase, result: string) =>
    providerCase.providerId === "typesafe"
        ? result
        : `{"success":true,"errors":[],"messages":[],"result":${result}}`;

const captureFetch = (
    respond: (
        index: number,
        url: string,
        init?: RequestInit,
    ) => Promise<Response> | Response,
) => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetch: Fetch = async (url, init) => {
        requests.push({ url, init });
        return respond(requests.length - 1, url, init);
    };
    return { fetch, requests };
};

const successResponse = (providerCase: ProviderCase) =>
    new Response(wrapResponse(providerCase, makeRawResult(providerCase)), {
        headers: { "content-type": "application/json" },
    });

const scoreRoundingResponse = (
    providerCase: ProviderCase,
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

for (const providerCase of providerCases) {
    if (providerCase.providerId === "cloudflare") {
        test(`${providerCase.name} ${providerCase.modelId === "clef" ? "normalizes" : "does not inherit"} the three-decimal score normalization`, async () => {
            const transport = captureFetch(() =>
                scoreRoundingResponse(providerCase, 1.819),
            );
            const provider = providerCase.createProvider(transport.fetch);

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
            expect(transport.requests).toHaveLength(1);
        });
    }

    if (providerCase.modelId === "clef") {
        const expectClefScoreRejection = async (reportedScore: number) => {
            const transport = captureFetch(() =>
                scoreRoundingResponse(providerCase, reportedScore),
            );
            const provider = providerCase.createProvider(transport.fetch);

            await expect(
                provider.evaluate(request, contextFor(providerCase)),
            ).rejects.toBeInstanceOf(SystemOneProviderError);
            expect(transport.requests).toHaveLength(1);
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
        expect(result.reportedModel).toBe(providerCase.requestedModel);
        expect(result.capabilityVersion).toBe("system-one-capabilities-v1");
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
            providerCase.modelId === "jev"
                ? "/v1/systemone"
                : `/ai/run/@cf/cloudflare/${providerCase.requestedModel}`,
        );
        expect(String(transport.requests[0]?.init?.body)).toContain(
            providerCase.requestedModel,
        );
        const sentBody = JSON.parse(String(transport.requests[0]?.init?.body));
        expect(sentBody.state).toEqual(request.state);
        expect(Object.keys(sentBody.questions)).toEqual(
            providerCase.providerId === "typesafe"
                ? Object.keys(request.questions)
                : ["q0", "q1", "q2"],
        );
    });

    test(`${providerCase.name} rejects malformed, duplicate-key and incomplete responses`, async () => {
        const wireAnswers = answersForWire(providerCase);
        const firstAnswer = Object.entries(wireAnswers)[0];
        if (firstAnswer === undefined)
            throw new Error("Missing System One answer fixture.");
        const missingAnswers = JSON.stringify(
            Object.fromEntries([firstAnswer]),
        );
        const unknownAnswers = JSON.stringify({
            ...wireAnswers,
            unexpected: { type: "noul", noul: 0.2 },
        });
        const choiceId =
            providerCase.providerId === "typesafe" ? "choice:behavior" : "q1";
        const invalidAnswers = Object.fromEntries(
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
        );
        const invalidConfidence = JSON.stringify(invalidAnswers);
        const scoreId =
            providerCase.providerId === "typesafe" ? "score:quality" : "q2";
        const withChangedScore = (
            change: (
                answer: Extract<SystemOneAnswer, { type: "score" }>,
            ) => Extract<SystemOneAnswer, { type: "score" }>,
        ) => {
            const entries: Array<[string, SystemOneAnswer]> = [];
            for (const [id, answer] of Object.entries(wireAnswers)) {
                entries.push([
                    id,
                    id === scoreId && answer.type === "score"
                        ? change(answer)
                        : answer,
                ]);
            }
            return JSON.stringify(Object.fromEntries(entries));
        };
        const invalidScoreLegend = withChangedScore((answer) => ({
            ...answer,
            legend: { ...answer.legend, "1": "not submitted" },
        }));
        const invalidWeightedScore = withChangedScore((answer) => ({
            ...answer,
            score: 1.25,
        }));
        const badResponses = [
            wrapResponse(
                providerCase,
                makeRawResult(providerCase, missingAnswers),
            ),
            wrapResponse(
                providerCase,
                makeRawResult(providerCase, unknownAnswers),
            ),
            wrapResponse(
                providerCase,
                makeRawResult(providerCase, invalidConfidence),
            ),
            wrapResponse(
                providerCase,
                makeRawResult(providerCase, invalidScoreLegend),
            ),
            wrapResponse(
                providerCase,
                makeRawResult(providerCase, invalidWeightedScore),
            ),
            wrapResponse(
                providerCase,
                makeRawResult(
                    providerCase,
                    JSON.stringify(answers),
                    "wrong-model",
                ),
            ),
            wrapResponse(
                providerCase,
                makeRawResult(providerCase).replace(
                    '"noul":0.91',
                    '"noul":1e999',
                ),
            ),
            wrapResponse(
                providerCase,
                makeRawResult(providerCase).replace(
                    '"noul":0.91',
                    '"noul":0.4,"noul":0.5',
                ),
            ),
            "{malformed",
        ];

        for (const body of badResponses) {
            const transport = captureFetch(() => new Response(body));
            const provider = providerCase.createProvider(transport.fetch);
            await expect(
                provider.evaluate(request, contextFor(providerCase)),
            ).rejects.toBeInstanceOf(SystemOneProviderError);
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

    test(`${providerCase.name} retries only bounded 429/529 responses and retains every attempt`, async () => {
        const transport = captureFetch((index) => {
            if (index === 0) return new Response("not-json", { status: 429 });
            if (index === 1)
                return new Response(new Uint8Array([0xff]), { status: 529 });
            return successResponse(providerCase);
        });
        const provider = providerCase.createProvider(transport.fetch);

        const result = await provider.evaluate(
            request,
            contextFor(providerCase),
        );

        expect(transport.requests).toHaveLength(3);
        expect(result.usage).toEqual([
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "failed",
                httpStatus: 429,
                usage: { unit: "unknown" },
            },
            {
                phase: "evaluation",
                attempt: 2,
                retry: true,
                outcome: "failed",
                httpStatus: 529,
                usage: { unit: "unknown" },
            },
            {
                phase: "evaluation",
                attempt: 3,
                retry: true,
                outcome: "succeeded",
                httpStatus: 200,
                usage: { unit: "tokens", input: 17, output: 5 },
            },
        ]);
    });

    test(`${providerCase.name} preserves reported usage when the retry budget is exhausted`, async () => {
        const errorBody =
            providerCase.providerId === "typesafe"
                ? JSON.stringify({
                      usage: { input_tokens: 3, output_tokens: 1 },
                  })
                : JSON.stringify({
                      result: { usage: { input_tokens: 3, output_tokens: 1 } },
                  });
        const transport = captureFetch(
            () => new Response(errorBody, { status: 429 }),
        );
        const provider = providerCase.createProvider(transport.fetch);

        await expect(
            provider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: [
                {
                    attempt: 1,
                    retry: false,
                    httpStatus: 429,
                    usage: { unit: "tokens", input: 3, output: 1 },
                },
                {
                    attempt: 2,
                    retry: true,
                    httpStatus: 429,
                    usage: { unit: "tokens", input: 3, output: 1 },
                },
                {
                    attempt: 3,
                    retry: true,
                    httpStatus: 429,
                    usage: { unit: "tokens", input: 3, output: 1 },
                },
            ],
        });
        expect(transport.requests).toHaveLength(3);
    });

    test(`${providerCase.name} preserves usage on HTTP, UTF-8 and transport failures`, async () => {
        const httpTransport = captureFetch(
            () => new Response("{}", { status: 413 }),
        );
        const httpProvider = providerCase.createProvider(httpTransport.fetch);
        await expect(
            httpProvider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: [
                {
                    phase: "evaluation",
                    attempt: 1,
                    retry: false,
                    httpStatus: 413,
                    outcome: "failed",
                },
            ],
        });
        expect(httpTransport.requests).toHaveLength(1);

        const utf8Transport = captureFetch(
            () => new Response(new Uint8Array([0xff])),
        );
        const utf8Provider = providerCase.createProvider(utf8Transport.fetch);
        await expect(
            utf8Provider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: [
                {
                    phase: "evaluation",
                    httpStatus: 200,
                    outcome: "failed",
                    usage: { unit: "unknown" },
                },
            ],
        });

        const networkTransport = captureFetch(async () => {
            throw new TypeError("synthetic transport failure");
        });
        const networkProvider = providerCase.createProvider(
            networkTransport.fetch,
        );
        await expect(
            networkProvider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: [
                {
                    phase: "evaluation",
                    attempt: 1,
                    retry: false,
                    httpStatus: 0,
                    outcome: "unknown",
                },
            ],
        });
    });
}

for (const providerCase of providerCases) {
    test(`${providerCase.name} makes only one conformance attempt`, async () => {
        const transport = captureFetch(
            () => new Response("not-json", { status: 429 }),
        );
        const provider = providerCase.createProvider(transport.fetch);
        const context: SystemOneEvaluationContext = {
            ...contextFor(providerCase),
            usagePhase: "conformance",
        };

        await expect(provider.evaluate(request, context)).rejects.toMatchObject(
            {
                usage: [
                    {
                        phase: "conformance",
                        attempt: 1,
                        retry: false,
                        outcome: "failed",
                        httpStatus: 429,
                    },
                ],
            },
        );
        expect(transport.requests).toHaveLength(1);
    });
}

test("conformance attempts are distinguished from review evaluation usage", async () => {
    const providerCase = providerCases.find(
        ({ providerId }) => providerId === "cloudflare",
    );
    if (providerCase === undefined)
        throw new Error("Missing Cloudflare provider fixture.");
    const transport = captureFetch(() => successResponse(providerCase));
    const provider = providerCase.createProvider(transport.fetch);
    const context: SystemOneEvaluationContext = {
        ...contextFor(providerCase),
        usagePhase: "conformance",
    };

    const result = await provider.evaluate(request, context);

    expect(result.usage[0]?.phase).toBe("conformance");
});

test("experimental Cloudflare evaluation requires an explicit opt-in before HTTP", async () => {
    const providerCase = providerCases[1];
    if (providerCase === undefined)
        throw new Error("Missing Cloudflare provider fixture.");
    const transport = captureFetch(() => successResponse(providerCase));
    const provider = providerCase.createProvider(transport.fetch);

    await expect(
        provider.evaluate(request, contextFor(providerCase, false)),
    ).rejects.toBeInstanceOf(SystemOneReadinessError);
    expect(transport.requests).toHaveLength(0);
});

test("local input budgets reject oversized data before HTTP and expose the documented model limits", async () => {
    const jev = getModelCapabilities("jev");
    const clef = getModelCapabilities("clef");
    const flash = getModelCapabilities("clef-flash");
    expect(jev.contextWindowTokens).toBe(64_000);
    if (jev.modelId !== "jev")
        throw new Error(
            "Jev capability registration returned a different model.",
        );
    expect(jev.readiness).toEqual({
        eligibility: "baseline",
        validation: "verified-adapter",
        reason: "Pinned small-input API conformance is verified; full-repository self-audit evidence is still required.",
    });
    expect(jev.supportedQuestionTypes).toEqual(["noul", "choice", "score"]);
    expect(jev.maxStatePlusLongestQuestionTokens).toBe(32_000);
    expect(jev.maxInputBytes).toBe(48_000);
    expect(clef.contextWindowTokens).toBe(65_536);
    expect(clef.maxQuestions).toBe(64);
    expect(clef.maxBodyBytes).toBe(13 * 1024 * 1024);
    expect(flash.contextWindowTokens).toBe(24_576);
    expect(flash.maxInputBytes).toBe(18_432);
    expect(flash.maxQuestions).toBe(64);
    expect(clef.usage.interpretation).toBe("reported-counter-not-coverage");
    expect(getModelCapabilities("jev", "typesafe").providerVersion).toBe(
        "api-v1",
    );
    expect(getModelCapabilities("clef", "cloudflare").modelVersion).toBe(
        "unversioned",
    );

    for (const providerCase of providerCases) {
        const transport = captureFetch(() => successResponse(providerCase));
        const provider = providerCase.createProvider(transport.fetch);
        const oversized: SystemOneRequest = {
            ...request,
            state: "x".repeat(50_000),
        };

        await expect(
            provider.evaluate(oversized, contextFor(providerCase)),
        ).rejects.toBeInstanceOf(SystemOneInputLimitError);
        expect(transport.requests).toHaveLength(0);
    }
});

test("provider-model bindings fail closed for a mismatched capability request", async () => {
    const providerCase = providerCases[0];
    if (providerCase === undefined)
        throw new Error("Missing Jev provider fixture.");
    const provider = providerCase.createProvider(async () =>
        successResponse(providerCase),
    );

    await expect(provider.getCapabilities("clef")).rejects.toThrow(
        "requested System One model",
    );
});

test("selection API exposes the chosen provider, model, binding, and capability profile", () => {
    const selection = resolveSystemOneSelection({
        provider: { name: "typesafe", apiKey: "typesafe-test-key" },
        fetch: async () => new Response("unused"),
    });

    expect(selection.providerId).toBe("typesafe");
    expect(selection.modelId).toBe("jev");
    expect(selection.modelDefinition).toEqual({
        modelId: "jev",
        modelFamily: "system-one",
        modelVersion: "1.13.0",
    });
    expect(selection.binding.requestModel).toBe("jev-1.13.0");
    expect(selection.capabilities).toBe(selection.binding.capabilities);
    expect(selection.provider.providerId).toBe("typesafe");
});

for (const providerCase of providerCases) {
    test(`${providerCase.name} adapter snapshots its binding at construction`, async () => {
        const registeredBinding = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS.find(
            ({ providerId, modelId }) =>
                providerId === providerCase.providerId &&
                modelId === providerCase.modelId,
        );
        if (registeredBinding === undefined)
            throw new Error("Missing provider/model binding fixture.");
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
        const choiceQuestion = mutableRequest.questions["choice:behavior"];
        if (choiceQuestion === undefined)
            throw new Error("Missing choice question fixture.");
        choiceQuestion.instructions = "mutated after call";
        contextPlanIds[0] = "mutated context plan";
        const sentBody = JSON.parse(String(transport.requests[0]?.init?.body));
        const choiceWireId =
            providerCase.providerId === "typesafe" ? "choice:behavior" : "q1";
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

test("model identity stays independent from providers and resolves alternate bindings by provider", () => {
    const jevBinding = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS.find(
        ({ modelId }) => modelId === "jev",
    );
    if (jevBinding === undefined)
        throw new Error("Missing Jev binding fixture.");
    const alternateBinding: SystemOneProviderModelBinding = {
        ...jevBinding,
        providerId: "cloudflare",
        requestModel: "jev-cloudflare-test",
        responseModel: "jev-cloudflare-test",
        catalogModel: "@cf/test/jev",
        capabilities: {
            ...jevBinding.capabilities,
            providerId: "cloudflare",
            providerVersion:
                SYSTEM_ONE_PROVIDER_DEFINITIONS.cloudflare.providerVersion,
        },
    };

    const resolved = resolveSystemOneBinding("jev", {
        providerId: "cloudflare",
        bindings: [alternateBinding],
    });

    expect(Object.keys(SYSTEM_ONE_MODEL_DEFINITIONS.jev)).toEqual([
        "modelId",
        "modelFamily",
        "modelVersion",
    ]);
    expect(resolved.providerId).toBe("cloudflare");
    expect(resolved.requestModel).toBe("jev-cloudflare-test");
    expect(resolved.capabilities.providerId).toBe("cloudflare");
});

test("provider registry rejects a binding whose capability identity disagrees", () => {
    const jevBinding = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS.find(
        ({ modelId }) => modelId === "jev",
    );
    if (jevBinding === undefined)
        throw new Error("Missing Jev binding fixture.");
    const mismatchedBinding: SystemOneProviderModelBinding = {
        ...jevBinding,
        capabilities: { ...jevBinding.capabilities, modelId: "clef" },
    };

    expect(() =>
        resolveSystemOneBinding("jev", { bindings: [mismatchedBinding] }),
    ).toThrow("do not match");
});

test("request validation rejects question types outside the selected capability profile", () => {
    const providerCase = providerCases[0];
    if (providerCase === undefined)
        throw new Error("Missing Jev provider fixture.");
    const jev = getModelCapabilities("jev");
    const restrictedCapabilities = {
        ...jev,
        supportedQuestionTypes: ["noul"] as const,
    };

    expect(() =>
        validateSystemOneRequest(
            request,
            restrictedCapabilities,
            contextFor(providerCase),
        ),
    ).toThrow("unsupported question type");
});

test("request validation requires context plan identities in audit metadata", async () => {
    const providerCase = providerCases[0];
    if (providerCase === undefined)
        throw new Error("Missing Jev provider fixture.");
    const transport = captureFetch(() => successResponse(providerCase));
    const provider = providerCase.createProvider(transport.fetch);
    const context = contextFor(providerCase);
    const audit = context.audit;
    if (audit === undefined) throw new Error("Missing audit identity fixture.");
    const invalidContext: SystemOneEvaluationContext = {
        ...context,
        audit: { ...audit, contextPlanIds: [] },
    };

    await expect(provider.evaluate(request, invalidContext)).rejects.toThrow(
        "audit context is incomplete",
    );
    expect(transport.requests).toHaveLength(0);
});

test("usage summary preserves attempts and totals independently by reported unit", () => {
    const attempts: SystemOneUsageAttempt[] = [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: 17, output: 5 },
        },
        {
            phase: "evaluation",
            attempt: 2,
            retry: true,
            outcome: "failed",
            httpStatus: 429,
            usage: { unit: "credits", input: 3, output: 1 },
        },
        {
            phase: "conformance",
            attempt: 1,
            retry: false,
            outcome: "unknown",
            httpStatus: 0,
            usage: { unit: "unknown" },
        },
        {
            phase: "conformance",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "__proto__", input: 2, output: 4 },
        },
    ];

    expect(summarizeSystemOneUsage(attempts)).toEqual({
        evaluationAttempts: 2,
        conformanceAttempts: 2,
        retryAttempts: 1,
        failedAttempts: 1,
        unknownAttempts: 1,
        unknownUsageAttempts: 1,
        totalsByUnit: Object.fromEntries([
            ["tokens", { input: 17, output: 5 }],
            ["credits", { input: 3, output: 1 }],
            ["__proto__", { input: 2, output: 4 }],
        ]),
        totalsByPhase: {
            evaluation: Object.fromEntries([
                ["tokens", { input: 17, output: 5 }],
                ["credits", { input: 3, output: 1 }],
            ]),
            conformance: Object.fromEntries([
                ["__proto__", { input: 2, output: 4 }],
            ]),
        },
        retryUsageByUnit: { credits: { input: 3, output: 1 } },
        failedUsageByUnit: { credits: { input: 3, output: 1 } },
    });
});

test("usage summary rejects nonfinite and negative counts and unit-total overflow", () => {
    const usageAttempt = (input: number, output: number, attempt = 1) =>
        ({
            phase: "evaluation",
            attempt,
            retry: attempt > 1,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input, output },
        }) satisfies SystemOneUsageAttempt;
    const invalidCounts = [
        [usageAttempt(-1, 0)],
        [usageAttempt(Number.NaN, 0)],
        [usageAttempt(0, Number.POSITIVE_INFINITY)],
    ];
    const overflowingTotal = [
        usageAttempt(Number.MAX_SAFE_INTEGER, 0),
        usageAttempt(1, 0, 2),
    ];

    for (const attempts of invalidCounts) {
        expect(() => summarizeSystemOneUsage(attempts)).toThrow(
            "finite and nonnegative",
        );
    }
    expect(() => summarizeSystemOneUsage(overflowingTotal)).toThrow(
        "overflowed its safe numeric range",
    );
});
