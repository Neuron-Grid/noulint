import { expect, test } from "bun:test";
import {
    getModelCapabilities,
    resolveSystemOneBinding,
    resolveSystemOneSelection,
    SYSTEM_ONE_MODEL_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_MODEL_BINDINGS,
} from "@/src/adapters/providers/registry.ts";
import {
    SystemOneInputLimitError,
    SystemOneReadinessError,
    validateSystemOneRequest,
} from "@/src/adapters/providers/system-one/core.ts";
import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import type {
    SystemOneEvaluationContext,
    SystemOneProviderModelBinding,
    SystemOneRequest,
    SystemOneUsageAttempt,
} from "@/src/audit/system-one/model.ts";
import {
    checkSystemOneUsage,
    summarizeSystemOneUsage,
} from "@/src/audit/system-one-usage.ts";
import {
    captureFetch,
    contextFor,
    providerCases,
    request,
    successResponse,
} from "@/test/system-one-test-helpers.ts";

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

test("Jev leaves provider capacity limits unconfigured while Cloudflare retains local limits", async () => {
    const jev = getModelCapabilities("jev");
    const clef = getModelCapabilities("clef");
    const flash = getModelCapabilities("clef-flash");
    if (jev.modelId !== "jev")
        throw new Error(
            "Jev capability registration returned a different model.",
        );
    expect(jev.capabilityVersion).toBe("system-one-capabilities-v2");
    expect(jev.maxBodyBytes).toBeNull();
    expect(jev.maxInputBytes).toBeNull();
    expect(jev.contextWindowTokens).toBeNull();
    expect(jev.contextSafetyMarginTokens).toBe(0);
    expect(jev.maxStatePlusLongestQuestionTokens).toBeNull();
    expect(jev.stateQuestionSafetyMarginTokens).toBe(0);
    expect(jev.readiness).toEqual({
        eligibility: "baseline",
        validation: "self-audited",
        reason: "Small-input API conformance and a full-repository production CLI self-audit with a verified certificate (2026-10-11) are recorded against jev-1.13.0; jev-latest may now resolve to a different version.",
    });
    expect(jev.supportedQuestionTypes).toEqual(["noul", "choice", "score"]);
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

    const cloudflareCase = providerCases.find(
        ({ providerId, modelId }) =>
            providerId === "cloudflare" && modelId === "clef",
    );
    if (cloudflareCase === undefined)
        throw new Error("Missing Cloudflare provider fixture.");
    const transport = captureFetch(() => successResponse(cloudflareCase));
    const provider = cloudflareCase.createProvider(transport.fetch);
    const oversized: SystemOneRequest = {
        ...request,
        state: "x".repeat(50_000),
    };

    await expect(
        provider.evaluate(oversized, contextFor(cloudflareCase)),
    ).rejects.toBeInstanceOf(SystemOneInputLimitError);
    expect(transport.requests).toHaveLength(0);
});

test("request budgets measure UTF-8 bytes before applying admission limits", () => {
    const binding = {
        requestModel: "jev-latest",
        questionIdStrategy: "preserve",
        capabilities: {
            maxQuestions: null,
            supportedQuestionTypes: ["noul", "choice", "score"],
            maxBodyBytes: 1_048_576,
            maxInputBytes: 48_000,
            contextWindowTokens: 64_000,
            contextSafetyMarginTokens: 16_000,
            maxStatePlusLongestQuestionTokens: 32_000,
            stateQuestionSafetyMarginTokens: 0,
        },
    } satisfies Parameters<typeof assessSystemOneRequestBudget>[1];
    const request: SystemOneRequest = {
        state: "雪",
        questions: {
            v: {
                type: "noul",
                instructions: "check",
                criteria: { true: "yes", false: "no" },
            },
        },
    };
    expect(assessSystemOneRequestBudget(request, binding)).toEqual({
        admitted: true,
        requestBytes: 132,
        inputBytes: 111,
        statePlusLongestQuestionBytes: 80,
        maxInputBytes: 48_000,
        maxBodyBytes: 1_048_576,
        reasons: [],
    });
    expect(
        assessSystemOneRequestBudget(request, {
            ...binding,
            capabilities: {
                ...binding.capabilities,
                maxInputBytes: 110,
                maxBodyBytes: 131,
            },
        }),
    ).toMatchObject({
        admitted: false,
        requestBytes: 132,
        inputBytes: 111,
        reasons: ["input-byte-budget", "body-limit"],
    });
});

test("request budgets reject a question that serializes to undefined", () => {
    const binding = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS[0];
    const question = {
        type: "noul" as const,
        instructions: "check",
        toJSON: () => undefined,
    };

    expect(
        assessSystemOneRequestBudget(
            { state: "source", questions: { v: question } },
            binding,
        ),
    ).toMatchObject({ admitted: false, reasons: ["serialization"] });
});

test("nullable request budgets disable only their own limits", () => {
    const binding = {
        requestModel: "jev-latest",
        questionIdStrategy: "preserve",
        capabilities: {
            maxQuestions: null,
            supportedQuestionTypes: ["noul", "choice", "score"],
            maxBodyBytes: 131,
            maxInputBytes: null,
            contextWindowTokens: null,
            contextSafetyMarginTokens: 0,
            maxStatePlusLongestQuestionTokens: null,
            stateQuestionSafetyMarginTokens: 0,
        },
    } satisfies Parameters<typeof assessSystemOneRequestBudget>[1];

    const bodyOnly = assessSystemOneRequestBudget(
        {
            state: "雪",
            questions: {
                v: {
                    type: "noul",
                    instructions: "check",
                    criteria: { true: "yes", false: "no" },
                },
            },
        },
        binding,
    );
    expect(bodyOnly).toMatchObject({
        admitted: false,
        reasons: ["body-limit"],
        maxInputBytes: null,
        maxBodyBytes: 131,
    });

    const inputOnly = assessSystemOneRequestBudget(
        {
            state: "雪",
            questions: {
                v: {
                    type: "noul",
                    instructions: "check",
                    criteria: { true: "yes", false: "no" },
                },
            },
        },
        {
            ...binding,
            capabilities: {
                ...binding.capabilities,
                maxBodyBytes: null,
                maxInputBytes: 110,
            },
        },
    );
    expect(inputOnly).toMatchObject({
        admitted: false,
        reasons: ["input-byte-budget"],
        maxInputBytes: 110,
        maxBodyBytes: null,
    });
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
        modelVersion: "latest",
    });
    expect(selection.binding.requestModel).toBe("jev-latest");
    expect(selection.binding.responseModel).toEqual({
        match: "prefix",
        prefix: "jev-",
    });
    expect(selection.capabilities).toBe(selection.binding.capabilities);
    expect(getModelCapabilities("jev")).toBe(selection.capabilities);
    expect(selection.provider.providerId).toBe("typesafe");
});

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
        responseModel: { match: "exact", model: "jev-cloudflare-test" },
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
    const invalidRetryAndCounts = {
        ...usageAttempt(-1, 0, 2),
        retry: false,
    };

    for (const attempts of invalidCounts) {
        expect(() => summarizeSystemOneUsage(attempts)).toThrow(
            "finite and nonnegative",
        );
    }
    expect(() => summarizeSystemOneUsage(overflowingTotal)).toThrow(
        "overflowed its safe numeric range",
    );
    expect(() => summarizeSystemOneUsage([invalidRetryAndCounts])).toThrow(
        "retry marker does not match its attempt number",
    );
});

test("usage checker returns invalid input as a result", () => {
    const result = checkSystemOneUsage([
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: -1, output: 0 },
        },
    ]);

    expect(result).toEqual({
        kind: "invalid",
        message: "System One usage counts must be finite and nonnegative.",
    });
});
