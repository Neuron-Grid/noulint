import { createCloudflareSystemOneProvider } from "@/src/adapters/providers/cloudflare-clef.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { createSystemOneProvider } from "@/src/adapters/providers/registry.ts";
import { createTypeSafeSystemOneProvider } from "@/src/adapters/providers/typesafe.ts";
import type {
    SystemOneAnswer,
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";
import type { SystemOneProvider } from "@/src/engine/ports/system-one.ts";

type ProviderCase = {
    name: string;
    providerId: "typesafe" | "cloudflare";
    modelId: SystemOneModelId;
    requestedModel: string;
    /** The model name a live response reports; a moving alias resolves to a concrete version. */
    reportedModel: string;
    createProvider: (fetch: Fetch) => SystemOneProvider;
    createBoundProvider: (
        binding: SystemOneProviderModelBinding,
        fetch: Fetch,
    ) => SystemOneProvider;
};

export const providerCases: readonly ProviderCase[] = [
    {
        name: "Jev",
        providerId: "typesafe",
        modelId: "jev",
        requestedModel: "jev-latest",
        reportedModel: "jev-1.13.0",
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

export const answersForWire = (providerCase: ProviderCase) => {
    if (providerCase.providerId === "typesafe") return answers;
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
    providerCase.providerId === "typesafe"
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
