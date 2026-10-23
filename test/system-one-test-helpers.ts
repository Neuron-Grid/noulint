import { createCloudflareSystemOneProvider } from "@/src/adapters/providers/cloudflare-clef.ts";
import {
    createCustomSystemOneBinding,
    createCustomSystemOneProvider,
} from "@/src/adapters/providers/custom.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { createSystemOneProvider } from "@/src/adapters/providers/registry.ts";
import { resolveSystemOneBinding } from "@/src/adapters/providers/system-one/catalog.ts";
import { createTypeSafeSystemOneProvider } from "@/src/adapters/providers/typesafe.ts";
import type {
    ModelCapabilities,
    SystemOneAnswer,
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProviderId,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";
import { hashCustomSystemOneDefinition } from "@/src/audit/system-one/provider-definition.ts";
import type { SystemOneProvider } from "@/src/engine/ports/system-one.ts";

type ProviderCase = {
    name: string;
    providerId: SystemOneProviderId;
    modelId: SystemOneModelId;
    requestedModel: string;
    /** The model name a live response reports; a moving alias resolves to a concrete version. */
    reportedModel: string;
    createProvider: (fetch: Fetch) => SystemOneProvider;
    createBoundProvider: (
        binding: SystemOneProviderModelBinding,
        fetch: Fetch,
    ) => SystemOneProvider;
    binding: SystemOneProviderModelBinding;
};

const customDefinition = {
    base_url: "https://system-one.invalid",
    model: "review-model-v1",
    response_model: { match: "exact", model: "review-model-v1" },
    http_headers: {},
    env_http_headers: {},
    readiness: { eligibility: "baseline" },
    context_window_tokens: 64_000,
    context_safety_margin_tokens: 16_000,
    max_input_bytes: 48_000,
    max_state_plus_longest_question_tokens: 32_000,
    state_question_safety_margin_tokens: 8_000,
    max_body_bytes: 1_048_576,
    max_response_bytes: 1_048_576,
    max_questions: null,
    timeout_ms: 30_000,
} as const;

const customBinding = createCustomSystemOneBinding({
    id: "fixture",
    model: "review-model",
    definition: customDefinition,
});
const jevBinding = resolveSystemOneBinding("jev", { providerId: "typesafe" });
const clefBinding = resolveSystemOneBinding("clef", {
    providerId: "cloudflare",
});
const clefFlashBinding = resolveSystemOneBinding("clef-flash", {
    providerId: "cloudflare",
});

export const providerCases: readonly ProviderCase[] = [
    {
        name: "Jev",
        providerId: "typesafe",
        modelId: "jev",
        requestedModel: "jev-latest",
        reportedModel: "jev-1.13.0",
        binding: jevBinding,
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
        reportedModel: "clef",
        binding: clefBinding,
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
        reportedModel: "clef-flash",
        binding: clefFlashBinding,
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
    {
        name: "Custom",
        providerId: customBinding.providerId,
        modelId: customBinding.modelId,
        requestedModel: customBinding.requestModel,
        reportedModel: "review-model-v1",
        binding: customBinding,
        createProvider: (fetch) =>
            createCustomSystemOneProvider({
                binding: customBinding,
                baseUrl: customDefinition.base_url,
                headers: {},
                fetch,
            }),
        createBoundProvider: (binding, fetch) =>
            createCustomSystemOneProvider({
                binding,
                baseUrl: customDefinition.base_url,
                headers: {},
                fetch,
            }),
    },
];

export const request: SystemOneRequest = {
    state: {
        source: `export const example = (value: string) => \`Δ:\${value}\`;`,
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

export const bindingWithCapabilities = (
    binding: SystemOneProviderModelBinding,
    capabilities: ModelCapabilities,
) => {
    const { definition, ...bindingWithoutDefinition } = binding;
    if (definition === undefined) return { ...binding, capabilities };
    const { definitionHash: _definitionHash, ...publicDefinition } = definition;
    return {
        ...bindingWithoutDefinition,
        capabilities,
        definition: {
            ...publicDefinition,
            definitionHash: hashCustomSystemOneDefinition(
                { ...bindingWithoutDefinition, capabilities },
                publicDefinition,
            ),
        },
    };
};

export const answers: Record<string, SystemOneAnswer> = {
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

export const contextFor = (
    providerCase: ProviderCase,
    experimentalOptIn = true,
): SystemOneEvaluationContext => ({
    evaluationId: "system-one-test-evaluation",
    modelId: providerCase.modelId,
    ...(providerCase.binding.capabilities.readiness.eligibility ===
    "experimental-opt-in"
        ? { experimentalOptIn }
        : {}),
    audit: {
        planId: "plan-17",
        snapshotHash: "snapshot-hash",
        ruleManifestHash: "rule-manifest-hash",
        scopeId: "scope-3",
        contextPlanIds: ["context-plan-2"],
        obligationIds: ["obligation-4"],
    },
});

export const answersForWire = (providerCase: ProviderCase) => {
    if (providerCase.binding.questionIdStrategy === "preserve") return answers;
    const entries = new Map<string, SystemOneAnswer>();
    const answerValues = Object.values(answers);
    for (const [index, answer] of answerValues.entries())
        entries.set(`q${index}`, answer);
    return Object.fromEntries(entries);
};

export const makeRawResult = (
    providerCase: ProviderCase,
    rawAnswers = JSON.stringify(answersForWire(providerCase)),
    model = providerCase.reportedModel,
) =>
    `{"model":${JSON.stringify(model)},"answers":${rawAnswers},"usage":{"input_tokens":17,"output_tokens":5}}`;

export const wrapResponse = (providerCase: ProviderCase, result: string) =>
    providerCase.providerId !== "cloudflare"
        ? result
        : `{"success":true,"errors":[],"messages":[],"result":${result}}`;

export const captureFetch = (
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

export const successResponse = (providerCase: ProviderCase) =>
    new Response(wrapResponse(providerCase, makeRawResult(providerCase)), {
        headers: { "content-type": "application/json" },
    });
