import { cloneAndFreezeSystemOneValue } from "@/src/audit/system-one/foundation.ts";
import type {
    BuiltinSystemOneModelId,
    BuiltinSystemOneProviderId,
    ModelCapabilities,
    SystemOneCapability,
    SystemOneModelDefinition,
    SystemOneProviderId,
    SystemOneProviderModelBinding,
} from "@/src/audit/system-one/model.ts";

export type SystemOneProviderDefinition = {
    providerId: SystemOneProviderId;
    providerVersion: string;
    endpoint: string;
    credential: "apiKey" | "apiToken";
    supportedCapabilities: readonly SystemOneCapability[];
};

// The catalog is shared by every caller, so each exported definition is a deeply frozen value.
export const SYSTEM_ONE_MODEL_DEFINITIONS = cloneAndFreezeSystemOneValue({
    jev: { modelId: "jev", modelFamily: "system-one", modelVersion: "latest" },
    clef: {
        modelId: "clef",
        modelFamily: "system-one",
        modelVersion: "unversioned",
    },
    "clef-flash": {
        modelId: "clef-flash",
        modelFamily: "system-one",
        modelVersion: "unversioned",
    },
} satisfies Record<BuiltinSystemOneModelId, SystemOneModelDefinition>);

const sharedCapabilities = [
    "bounded-transport",
    "question-id-preservation",
    "strict-json-response",
    "typed-answers",
    "usage-accounting",
] as const;

export const SYSTEM_ONE_PROVIDER_DEFINITIONS = cloneAndFreezeSystemOneValue({
    typesafe: {
        providerId: "typesafe",
        providerVersion: "api-v1",
        endpoint: "https://api.typesafe.ai/v1/systemone",
        credential: "apiKey",
        supportedCapabilities: sharedCapabilities,
    },
    cloudflare: {
        providerId: "cloudflare",
        providerVersion: "api-v4",
        endpoint:
            "https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{catalogModel}",
        credential: "apiToken",
        supportedCapabilities: sharedCapabilities,
    },
} satisfies Record<BuiltinSystemOneProviderId, SystemOneProviderDefinition>);

const capabilities = {
    typesafeJev: {
        capabilityVersion: "system-one-capabilities-v1",
        providerId: "typesafe",
        modelId: "jev",
        modelFamily: SYSTEM_ONE_MODEL_DEFINITIONS.jev.modelFamily,
        modelVersion: SYSTEM_ONE_MODEL_DEFINITIONS.jev.modelVersion,
        providerVersion:
            SYSTEM_ONE_PROVIDER_DEFINITIONS.typesafe.providerVersion,
        supportedQuestionTypes: ["noul", "choice", "score"],
        requiredCapabilities: sharedCapabilities,
        maxQuestions: null,
        maxBodyBytes: 1024 * 1024,
        maxResponseBytes: 1024 * 1024,
        maxInputBytes: 48_000,
        contextWindowTokens: 64_000,
        contextSafetyMarginTokens: 16_000,
        maxStatePlusLongestQuestionTokens: 32_000,
        stateQuestionSafetyMarginTokens: 8_000,
        modalities: ["text"],
        inputFormats: ["text", "json"],
        timeoutMs: 30_000,
        retry: {
            maxAttempts: 4,
            statuses: Array.from(
                { length: 500 },
                (_, index) => index + 100,
            ).filter((status) => status !== 200),
            initialBackoffMs: 100,
            maxBackoffMs: 1_000,
        } as const,
        usage: {
            unit: "tokens",
            interpretation: "reported-counter-not-coverage",
        },
        conformance: { mode: "none", inputCoverage: "not-proven" },
        limitations: [
            "The request uses the upstream jev-latest alias, which can move; any reported jev-* model is accepted, and one audit must report a single model.",
            "The 1 MiB request/response caps and timeout are local safeguards, not TypeSafe service limits.",
            "UTF-8 byte budgets conservatively bound the documented token limits with a 25% margin.",
            "The provider-reported usage counter does not prove source coverage.",
            "Small-input live conformance and a full-repository production CLI self-audit with a verified certificate (2026-10-11) are recorded against jev-1.13.0, not against later versions behind jev-latest; readiness does not certify model judgment accuracy.",
        ],
        readiness: {
            eligibility: "baseline",
            validation: "self-audited",
            reason: "Small-input API conformance and a full-repository production CLI self-audit with a verified certificate (2026-10-11) are recorded against jev-1.13.0; jev-latest may now resolve to a different version.",
        },
    },
    cloudflareClef: {
        capabilityVersion: "system-one-capabilities-v1",
        providerId: "cloudflare",
        modelId: "clef",
        modelFamily: SYSTEM_ONE_MODEL_DEFINITIONS.clef.modelFamily,
        modelVersion: SYSTEM_ONE_MODEL_DEFINITIONS.clef.modelVersion,
        providerVersion:
            SYSTEM_ONE_PROVIDER_DEFINITIONS.cloudflare.providerVersion,
        supportedQuestionTypes: ["noul", "choice", "score"],
        requiredCapabilities: sharedCapabilities,
        maxQuestions: 64,
        maxBodyBytes: 13 * 1024 * 1024,
        maxResponseBytes: 1024 * 1024,
        maxInputBytes: 49_152,
        contextWindowTokens: 65_536,
        contextSafetyMarginTokens: 16_384,
        modalities: ["text"],
        inputFormats: ["text", "json"],
        timeoutMs: 120_000,
        retry: {
            maxAttempts: 4,
            statuses: Array.from(
                { length: 500 },
                (_, index) => index + 100,
            ).filter((status) => status !== 200),
            initialBackoffMs: 100,
            maxBackoffMs: 1_000,
        } as const,
        usage: {
            unit: "tokens",
            interpretation: "reported-counter-not-coverage",
        },
        conformance: { mode: "diagnostic-only", inputCoverage: "not-proven" },
        limitations: [
            "Cloudflare documents truncation of long text state; usage does not establish visible coverage.",
            "This adapter accepts text and JSON state only; it does not expose the model's documented media inputs.",
            "The 13 MiB request and 1 MiB response caps are local transport safeguards, not Cloudflare service limits.",
            "The UTF-8 byte budget is an application guard with a 25% margin, not a provider guarantee.",
            "Clef scores are normalized to their probability-weighted value only when the reported score exactly matches that value rounded to three decimals (maximum difference 0.0005); other mismatches fail closed.",
            "Hosted conformance is incomplete; normal CLI readiness requires explicit experimental opt-in.",
        ],
        readiness: {
            eligibility: "experimental-opt-in",
            validation: "pending-evidence",
            reason: "Hosted input conformance has not been established.",
        },
    },
    cloudflareClefFlash: {
        capabilityVersion: "system-one-capabilities-v1",
        providerId: "cloudflare",
        modelId: "clef-flash",
        modelFamily: SYSTEM_ONE_MODEL_DEFINITIONS["clef-flash"].modelFamily,
        modelVersion: SYSTEM_ONE_MODEL_DEFINITIONS["clef-flash"].modelVersion,
        providerVersion:
            SYSTEM_ONE_PROVIDER_DEFINITIONS.cloudflare.providerVersion,
        supportedQuestionTypes: ["noul", "choice", "score"],
        requiredCapabilities: sharedCapabilities,
        maxQuestions: 64,
        maxBodyBytes: 13 * 1024 * 1024,
        maxResponseBytes: 1024 * 1024,
        maxInputBytes: 18_432,
        contextWindowTokens: 24_576,
        contextSafetyMarginTokens: 6_144,
        modalities: ["text"],
        inputFormats: ["text", "json"],
        timeoutMs: 120_000,
        retry: {
            maxAttempts: 4,
            statuses: Array.from(
                { length: 500 },
                (_, index) => index + 100,
            ).filter((status) => status !== 200),
            initialBackoffMs: 100,
            maxBackoffMs: 1_000,
        } as const,
        usage: {
            unit: "tokens",
            interpretation: "reported-counter-not-coverage",
        },
        conformance: { mode: "diagnostic-only", inputCoverage: "not-proven" },
        limitations: [
            "Cloudflare documents truncation of long text state; usage does not establish visible coverage.",
            "This adapter accepts text and JSON state only; it does not expose the model's documented media inputs.",
            "The 13 MiB request and 1 MiB response caps are local transport safeguards, not Cloudflare service limits.",
            "The UTF-8 byte budget is an application guard with a 25% margin, not a provider guarantee.",
            "Hosted conformance is incomplete; normal CLI readiness requires explicit experimental opt-in.",
        ],
        readiness: {
            eligibility: "experimental-opt-in",
            validation: "pending-evidence",
            reason: "Hosted input conformance has not been established.",
        },
    },
} satisfies Record<string, ModelCapabilities>;

export const SYSTEM_ONE_PROVIDER_MODEL_BINDINGS = cloneAndFreezeSystemOneValue([
    {
        providerId: "typesafe",
        modelId: "jev",
        requestModel: "jev-latest",
        responseModel: { match: "prefix", prefix: "jev-" },
        questionIdStrategy: "preserve",
        capabilities: capabilities.typesafeJev,
    },
    {
        providerId: "cloudflare",
        modelId: "clef",
        requestModel: "clef",
        responseModel: { match: "exact", model: "clef" },
        catalogModel: "@cf/cloudflare/clef",
        questionIdStrategy: "sequential",
        capabilities: capabilities.cloudflareClef,
    },
    {
        providerId: "cloudflare",
        modelId: "clef-flash",
        requestModel: "clef-flash",
        responseModel: { match: "exact", model: "clef-flash" },
        catalogModel: "@cf/cloudflare/clef-flash",
        questionIdStrategy: "sequential",
        capabilities: capabilities.cloudflareClefFlash,
    },
] as const satisfies readonly SystemOneProviderModelBinding[]);

/** Resolves one provider/model binding, optionally against an injected catalog for isolated selection tests.
 * @param modelId Canonical model identifier.
 * @param options Provider selector and binding catalog.
 */
export const resolveSystemOneBinding = (
    modelId: string,
    options: {
        providerId?: SystemOneProviderId;
        bindings?: readonly SystemOneProviderModelBinding[];
    } = {},
) => {
    const bindings = options.bindings ?? SYSTEM_ONE_PROVIDER_MODEL_BINDINGS;
    const matches = bindings.filter(
        (binding) =>
            binding.modelId === modelId &&
            (options.providerId === undefined ||
                binding.providerId === options.providerId),
    );
    if (matches.length === 0)
        throw new Error("Unsupported System One provider/model binding.");
    if (matches.length > 1)
        throw new Error(
            "System One model has multiple provider bindings; specify a provider.",
        );
    const binding = matches[0];
    if (binding === undefined)
        throw new Error("Unsupported System One provider/model binding.");
    const provider = Object.values(SYSTEM_ONE_PROVIDER_DEFINITIONS).find(
        (definition) => definition.providerId === binding.providerId,
    );
    const model = Object.values(SYSTEM_ONE_MODEL_DEFINITIONS).find(
        (definition) => definition.modelId === binding.modelId,
    );
    if (provider === undefined || model === undefined) {
        throw new Error("Unsupported System One provider/model definition.");
    }
    const capabilitiesMatchBinding =
        binding.capabilities.providerId === binding.providerId &&
        binding.capabilities.modelId === binding.modelId &&
        binding.capabilities.modelFamily === model.modelFamily &&
        binding.capabilities.modelVersion === model.modelVersion &&
        binding.capabilities.providerVersion === provider.providerVersion;
    const requirementsAreSupported =
        binding.capabilities.requiredCapabilities.every((capability) =>
            provider.supportedCapabilities.includes(capability),
        );
    if (!capabilitiesMatchBinding || !requirementsAreSupported) {
        throw new Error(
            "System One binding capabilities do not match its provider/model definition.",
        );
    }
    return binding;
};

/** Resolves a model's registered capabilities, requiring a provider when the model is ambiguous.
 * @param modelId Canonical model identifier.
 * @param providerId Provider identifier when the model has multiple bindings.
 */
export const getModelCapabilities = (
    modelId: string,
    providerId?: SystemOneProviderId,
) =>
    resolveSystemOneBinding(
        modelId,
        providerId === undefined ? {} : { providerId },
    ).capabilities;
