import { hashJson } from "@/src/audit/coverage/value.ts";
import type {
    SystemOneProviderDefinitionEvidence,
    SystemOneProviderModelBinding,
} from "@/src/audit/system-one/model.ts";

type BindingDefinition = Omit<SystemOneProviderModelBinding, "definition">;
type PublicDefinition = Omit<
    SystemOneProviderDefinitionEvidence,
    "definitionHash"
>;

const customRetryStatuses = Array.from(
    { length: 500 },
    (_, index) => index + 100,
).filter((status) => status !== 200);
const managedHeaderNames = new Set([
    "authorization",
    "content-type",
    "accept",
    "host",
    "content-length",
    "content-encoding",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "te",
    "trailer",
    "upgrade",
    "expect",
]);

const hasKeys = (
    value: object,
    required: readonly string[],
    optional: readonly string[] = [],
) => {
    const keys = Object.keys(value);
    return (
        required.every((key) => keys.includes(key)) &&
        keys.every((key) => required.includes(key) || optional.includes(key))
    );
};

/** Hashes the effective binding and public user-config provenance, excluding all secret values. */
export const hashCustomSystemOneDefinition = (
    binding: BindingDefinition,
    definition: PublicDefinition,
) => hashJson({ binding, definition });

const validModelName = (value: string) =>
    value.length > 0 && value.trim() === value && !/[\p{Cc}]/u.test(value);

const validResponseModel = (binding: SystemOneProviderModelBinding) =>
    binding.responseModel.match === "exact"
        ? hasKeys(binding.responseModel, ["match", "model"]) &&
          validModelName(binding.responseModel.model)
        : binding.responseModel.match === "prefix" &&
          hasKeys(binding.responseModel, ["match", "prefix"]) &&
          validModelName(binding.responseModel.prefix);

const validCustomIds = (binding: SystemOneProviderModelBinding) =>
    hasKeys(
        binding,
        [
            "providerId",
            "modelId",
            "requestModel",
            "responseModel",
            "questionIdStrategy",
            "capabilities",
            "definition",
        ],
        ["catalogModel"],
    ) &&
    /^custom-provider:[a-z][a-z0-9_-]{0,63}$/u.test(binding.providerId) &&
    /^custom-model:[a-z][a-z0-9_-]{0,63}$/u.test(binding.modelId);

const validDefinitionUrl = (
    definition: SystemOneProviderDefinitionEvidence,
) => {
    if (!URL.canParse(definition.baseUrl)) return false;
    const url = new URL(definition.baseUrl);
    return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.search === "" &&
        url.hash === "" &&
        !/[?#]/u.test(definition.baseUrl) &&
        !/[\s\p{Cc}\\]/u.test(definition.baseUrl) &&
        url.href.replace(/\/+$/u, "") === definition.baseUrl
    );
};

const validHeaderNames = (names: readonly string[]) =>
    names.every(
        (name, index) =>
            /^[!#$%&'*+.^_`|~0-9a-z-]+$/u.test(name) &&
            !managedHeaderNames.has(name) &&
            !name.startsWith("proxy-") &&
            names.indexOf(name) === index,
    );

const validDefinitionHeaders = (
    definition: SystemOneProviderDefinitionEvidence,
) =>
    hasKeys(
        definition,
        ["origin", "baseUrl", "headerNames", "definitionHash"],
        ["envKey"],
    ) &&
    hasKeys(definition.headerNames, ["http", "environment"]) &&
    validHeaderNames(definition.headerNames.http) &&
    validHeaderNames(definition.headerNames.environment) &&
    hashJson(definition.headerNames.http) ===
        hashJson(definition.headerNames.http.toSorted()) &&
    hashJson(definition.headerNames.environment) ===
        hashJson(definition.headerNames.environment.toSorted()) &&
    definition.headerNames.http.every(
        (name) => !definition.headerNames.environment.includes(name),
    );

const validCapabilityShape = (binding: SystemOneProviderModelBinding) => {
    const { capabilities } = binding;
    return (
        hasKeys(capabilities, [
            "capabilityVersion",
            "providerId",
            "modelId",
            "modelFamily",
            "modelVersion",
            "providerVersion",
            "supportedQuestionTypes",
            "requiredCapabilities",
            "maxQuestions",
            "maxBodyBytes",
            "maxResponseBytes",
            "maxInputBytes",
            "contextWindowTokens",
            "contextSafetyMarginTokens",
            "maxStatePlusLongestQuestionTokens",
            "stateQuestionSafetyMarginTokens",
            "modalities",
            "inputFormats",
            "timeoutMs",
            "retry",
            "usage",
            "conformance",
            "limitations",
            "readiness",
        ]) &&
        hasKeys(capabilities.retry, [
            "maxAttempts",
            "statuses",
            "initialBackoffMs",
            "maxBackoffMs",
        ]) &&
        hasKeys(capabilities.usage, ["unit", "interpretation"]) &&
        hasKeys(capabilities.conformance, ["mode", "inputCoverage"]) &&
        hasKeys(capabilities.readiness, ["eligibility", "validation", "reason"])
    );
};

const validCapabilityIdentity = (binding: SystemOneProviderModelBinding) => {
    const { capabilities } = binding;
    return (
        validCapabilityShape(binding) &&
        capabilities.providerId === binding.providerId &&
        capabilities.modelId === binding.modelId &&
        capabilities.modelFamily === "system-one" &&
        capabilities.modelVersion === "unversioned" &&
        capabilities.providerVersion === "user-defined-v1" &&
        capabilities.capabilityVersion ===
            "system-one-custom-capabilities-v1" &&
        (capabilities.readiness.eligibility === "baseline" ||
            capabilities.readiness.eligibility === "experimental-opt-in") &&
        capabilities.readiness.validation === "pending-evidence" &&
        hashJson(capabilities.supportedQuestionTypes) ===
            hashJson(["noul", "choice", "score"]) &&
        hashJson(capabilities.requiredCapabilities) ===
            hashJson([
                "bounded-transport",
                "question-id-preservation",
                "strict-json-response",
                "typed-answers",
                "usage-accounting",
            ]) &&
        hashJson(capabilities.modalities) === hashJson(["text"]) &&
        hashJson(capabilities.inputFormats) === hashJson(["text", "json"]) &&
        binding.questionIdStrategy === "preserve"
    );
};

const validCapabilityTransport = (binding: SystemOneProviderModelBinding) => {
    const { capabilities } = binding;
    return (
        hasKeys(capabilities.retry, [
            "maxAttempts",
            "statuses",
            "initialBackoffMs",
            "maxBackoffMs",
        ]) &&
        hasKeys(capabilities.usage, ["unit", "interpretation"]) &&
        hasKeys(capabilities.conformance, ["mode", "inputCoverage"]) &&
        capabilities.usage.unit === "tokens" &&
        capabilities.usage.interpretation === "reported-counter-not-coverage" &&
        capabilities.conformance.mode === "none" &&
        capabilities.conformance.inputCoverage === "not-proven" &&
        capabilities.retry.maxAttempts === 4 &&
        capabilities.retry.initialBackoffMs === 100 &&
        capabilities.retry.maxBackoffMs === 1_000 &&
        hashJson(capabilities.retry.statuses) ===
            hashJson(customRetryStatuses) &&
        hashJson(capabilities.limitations) ===
            hashJson([
                "Declared and default limits are local budgets and are not verified against the provider.",
                "Live provider conformance has not been established.",
                "Reported usage does not prove request context coverage.",
            ])
    );
};

const validPositiveInteger = (value: number) =>
    Number.isSafeInteger(value) && value > 0;

const validCapabilityBudget = (binding: SystemOneProviderModelBinding) => {
    const { capabilities } = binding;
    const maxQuestionsValid =
        capabilities.maxQuestions === null ||
        validPositiveInteger(capabilities.maxQuestions);
    const stateQuestionLimit = capabilities.maxStatePlusLongestQuestionTokens;
    const stateQuestionMargin = capabilities.stateQuestionSafetyMarginTokens;
    return (
        maxQuestionsValid &&
        capabilities.maxBodyBytes !== null &&
        validPositiveInteger(capabilities.maxBodyBytes) &&
        validPositiveInteger(capabilities.maxResponseBytes) &&
        capabilities.maxInputBytes !== null &&
        validPositiveInteger(capabilities.maxInputBytes) &&
        capabilities.contextWindowTokens !== null &&
        validPositiveInteger(capabilities.contextWindowTokens) &&
        Number.isSafeInteger(capabilities.contextSafetyMarginTokens) &&
        capabilities.contextSafetyMarginTokens >= 0 &&
        capabilities.contextSafetyMarginTokens <
            capabilities.contextWindowTokens &&
        stateQuestionLimit !== undefined &&
        stateQuestionLimit !== null &&
        validPositiveInteger(stateQuestionLimit) &&
        stateQuestionMargin !== undefined &&
        Number.isSafeInteger(stateQuestionMargin) &&
        stateQuestionMargin >= 0 &&
        stateQuestionMargin < stateQuestionLimit &&
        validPositiveInteger(capabilities.timeoutMs) &&
        capabilities.timeoutMs <= 2_147_483_647
    );
};

const validCustomBinding = (binding: SystemOneProviderModelBinding) =>
    validCustomIds(binding) &&
    validModelName(binding.requestModel) &&
    validResponseModel(binding) &&
    validCapabilityIdentity(binding) &&
    validCapabilityTransport(binding) &&
    validCapabilityBudget(binding);

const checkCustomSystemOneBinding = (
    binding: SystemOneProviderModelBinding,
) => {
    const definition = binding.definition;
    if (definition === undefined)
        return binding.providerId.startsWith("custom-provider:") ||
            binding.modelId.startsWith("custom-model:")
            ? "Custom System One binding is missing its definition evidence."
            : null;
    const { definitionHash, ...publicDefinition } = definition;
    const { definition: _definition, ...bindingWithoutDefinition } = binding;
    if (
        definition.origin !== "user-config" ||
        !validCustomBinding(binding) ||
        !validDefinitionUrl(definition) ||
        !validDefinitionHeaders(definition) ||
        (definition.envKey !== undefined &&
            !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(definition.envKey)) ||
        !/^[a-f0-9]{64}$/u.test(definitionHash) ||
        hashCustomSystemOneDefinition(
            bindingWithoutDefinition,
            publicDefinition,
        ) !== definitionHash
    ) {
        return "Custom System One binding definition evidence is invalid.";
    }
    return null;
};

/** Converts malformed serialized bindings to a fail-closed validation result. */
export const customSystemOneBindingFailure = (
    binding: SystemOneProviderModelBinding,
) => {
    try {
        return checkCustomSystemOneBinding(binding);
    } catch {
        return "Custom System One binding definition evidence is invalid.";
    }
};
