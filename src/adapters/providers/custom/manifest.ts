import type {
    ModelCapabilities,
    SystemOneModelId,
    SystemOneProviderId,
    SystemOneProviderModelBinding,
} from "@/src/audit/system-one/model.ts";
import { hashCustomSystemOneDefinition } from "@/src/audit/system-one/provider-definition.ts";
import type { CustomProviderConfiguration } from "@/src/config/user-config.ts";

const sharedCapabilities = [
    "bounded-transport",
    "question-id-preservation",
    "strict-json-response",
    "typed-answers",
    "usage-accounting",
] as const;

const capabilitiesFor = (
    providerId: SystemOneProviderId,
    modelId: SystemOneModelId,
    definition: CustomProviderConfiguration,
) =>
    ({
        capabilityVersion: "system-one-custom-capabilities-v1",
        providerId,
        modelId,
        modelFamily: "system-one",
        modelVersion: "unversioned",
        providerVersion: "user-defined-v1",
        supportedQuestionTypes: ["noul", "choice", "score"],
        requiredCapabilities: sharedCapabilities,
        maxQuestions: definition.max_questions,
        maxBodyBytes: definition.max_body_bytes,
        maxResponseBytes: definition.max_response_bytes,
        maxInputBytes: definition.max_input_bytes,
        contextWindowTokens: definition.context_window_tokens,
        contextSafetyMarginTokens: definition.context_safety_margin_tokens,
        maxStatePlusLongestQuestionTokens:
            definition.max_state_plus_longest_question_tokens,
        stateQuestionSafetyMarginTokens:
            definition.state_question_safety_margin_tokens,
        modalities: ["text"],
        inputFormats: ["text", "json"],
        timeoutMs: definition.timeout_ms,
        retry: {
            maxAttempts: 4,
            statuses: Array.from(
                { length: 500 },
                (_, index) => index + 100,
            ).filter((status) => status !== 200),
            initialBackoffMs: 100,
            maxBackoffMs: 1_000,
        },
        usage: {
            unit: "tokens",
            interpretation: "reported-counter-not-coverage",
        },
        conformance: { mode: "none", inputCoverage: "not-proven" },
        limitations: [
            "Declared and default limits are local budgets and are not verified against the provider.",
            "Live provider conformance has not been established.",
            "Reported usage does not prove request context coverage.",
        ],
        readiness: {
            eligibility: definition.readiness.eligibility,
            validation: "pending-evidence",
            reason: "Live provider conformance has not been established.",
        },
    }) satisfies ModelCapabilities;

/** Creates a local capability manifest for a validated user-defined provider. */
export const createCustomSystemOneBinding = (options: {
    id: string;
    model: string;
    definition: CustomProviderConfiguration;
}) => {
    const providerId: SystemOneProviderId = `custom-provider:${options.id}`;
    const modelId: SystemOneModelId = `custom-model:${options.model}`;
    const { definition } = options;
    const capabilities = capabilitiesFor(providerId, modelId, definition);
    const binding = {
        providerId,
        modelId,
        requestModel: definition.model,
        responseModel: definition.response_model,
        questionIdStrategy: "preserve",
        capabilities,
    } satisfies SystemOneProviderModelBinding;
    const publicDefinition = {
        origin: "user-config" as const,
        baseUrl: definition.base_url,
        headerNames: {
            http: Object.keys(definition.http_headers).sort(),
            environment: Object.keys(definition.env_http_headers).sort(),
        },
        ...(definition.env_key === undefined
            ? {}
            : { envKey: definition.env_key }),
    };
    return {
        ...binding,
        definition: {
            ...publicDefinition,
            definitionHash: hashCustomSystemOneDefinition(
                binding,
                publicDefinition,
            ),
        },
    } satisfies SystemOneProviderModelBinding;
};
