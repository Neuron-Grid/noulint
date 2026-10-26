import {
    type CertificateBinding,
    digest,
} from "@/scripts/certificate-verification/verification-shared.ts";

const validCertificateModelName = (value: string) =>
    value.length > 0 && value.trim() === value && !/[\p{Cc}]/u.test(value);

const certificateHasKeys = (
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

const validCertificateResponseModel = (binding: CertificateBinding) =>
    binding.responseModel.match === "exact"
        ? certificateHasKeys(binding.responseModel, ["match", "model"]) &&
          validCertificateModelName(binding.responseModel.model)
        : binding.responseModel.match === "prefix" &&
          certificateHasKeys(binding.responseModel, ["match", "prefix"]) &&
          validCertificateModelName(binding.responseModel.prefix);

const validCertificateBaseUrl = (baseUrl: string) => {
    if (!URL.canParse(baseUrl)) return false;
    const url = new URL(baseUrl);
    return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.search === "" &&
        url.hash === "" &&
        !/[?#]/u.test(baseUrl) &&
        !/[\s\p{Cc}\\]/u.test(baseUrl) &&
        url.href.replace(/\/+$/u, "") === baseUrl
    );
};

const validCertificateHeaders = (binding: CertificateBinding) => {
    const { http, environment } = binding.definition?.headerNames ?? {
        http: [],
        environment: [],
    };
    const validNames = (names: readonly string[]) =>
        names.every(
            (name, index) =>
                /^[!#$%&'*+.^_`|~0-9a-z-]+$/u.test(name) &&
                !managedHeaderNames.has(name) &&
                !name.startsWith("proxy-") &&
                names.indexOf(name) === index,
        );
    return (
        certificateHasKeys(binding.definition?.headerNames ?? {}, [
            "http",
            "environment",
        ]) &&
        validNames(http) &&
        validNames(environment) &&
        digest(http) === digest(http.toSorted()) &&
        digest(environment) === digest(environment.toSorted()) &&
        http.every((name) => !environment.includes(name))
    );
};

const validCertificateBindingShape = (binding: CertificateBinding) =>
    certificateHasKeys(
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
    );

const validCertificateCapabilityShape = (binding: CertificateBinding) => {
    const { capabilities } = binding;
    return (
        certificateHasKeys(capabilities, [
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
        certificateHasKeys(capabilities.retry, [
            "maxAttempts",
            "statuses",
            "initialBackoffMs",
            "maxBackoffMs",
        ]) &&
        certificateHasKeys(capabilities.usage, ["unit", "interpretation"]) &&
        certificateHasKeys(capabilities.conformance, [
            "mode",
            "inputCoverage",
        ]) &&
        certificateHasKeys(capabilities.readiness, [
            "eligibility",
            "validation",
            "reason",
        ])
    );
};

const validCertificateCapabilityIdentity = (binding: CertificateBinding) => {
    const { capabilities } = binding;
    return (
        validCertificateBindingShape(binding) &&
        validCertificateCapabilityShape(binding) &&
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
        digest(capabilities.supportedQuestionTypes) ===
            digest(["noul", "choice", "score"]) &&
        digest(capabilities.requiredCapabilities) ===
            digest([
                "bounded-transport",
                "question-id-preservation",
                "strict-json-response",
                "typed-answers",
                "usage-accounting",
            ]) &&
        digest(capabilities.modalities) === digest(["text"]) &&
        digest(capabilities.inputFormats) === digest(["text", "json"]) &&
        capabilities.usage.unit === "tokens" &&
        capabilities.usage.interpretation === "reported-counter-not-coverage" &&
        capabilities.conformance.mode === "none" &&
        capabilities.conformance.inputCoverage === "not-proven" &&
        binding.questionIdStrategy === "preserve"
    );
};

const validCertificateRetry = (binding: CertificateBinding) => {
    const { retry, limitations } = binding.capabilities;
    return (
        retry.maxAttempts === 4 &&
        retry.initialBackoffMs === 100 &&
        retry.maxBackoffMs === 1_000 &&
        digest(retry.statuses) === digest(customRetryStatuses) &&
        digest(limitations) ===
            digest([
                "Declared and default limits are local budgets and are not verified against the provider.",
                "Live provider conformance has not been established.",
                "Reported usage does not prove request context coverage.",
            ])
    );
};

const validCertificateBudget = (binding: CertificateBinding) => {
    const { capabilities } = binding;
    return (
        (capabilities.maxQuestions === null ||
            (Number.isSafeInteger(capabilities.maxQuestions) &&
                capabilities.maxQuestions > 0)) &&
        capabilities.maxBodyBytes !== null &&
        Number.isSafeInteger(capabilities.maxBodyBytes) &&
        capabilities.maxBodyBytes > 0 &&
        Number.isSafeInteger(capabilities.maxResponseBytes) &&
        capabilities.maxResponseBytes > 0 &&
        capabilities.maxInputBytes !== null &&
        Number.isSafeInteger(capabilities.maxInputBytes) &&
        capabilities.maxInputBytes > 0 &&
        capabilities.contextWindowTokens !== null &&
        Number.isSafeInteger(capabilities.contextWindowTokens) &&
        capabilities.contextWindowTokens > 0 &&
        Number.isSafeInteger(capabilities.contextSafetyMarginTokens) &&
        capabilities.contextSafetyMarginTokens >= 0 &&
        capabilities.contextSafetyMarginTokens <
            capabilities.contextWindowTokens &&
        capabilities.maxStatePlusLongestQuestionTokens !== undefined &&
        capabilities.maxStatePlusLongestQuestionTokens !== null &&
        Number.isSafeInteger(capabilities.maxStatePlusLongestQuestionTokens) &&
        capabilities.maxStatePlusLongestQuestionTokens > 0 &&
        capabilities.stateQuestionSafetyMarginTokens !== undefined &&
        Number.isSafeInteger(capabilities.stateQuestionSafetyMarginTokens) &&
        capabilities.stateQuestionSafetyMarginTokens >= 0 &&
        capabilities.stateQuestionSafetyMarginTokens <
            capabilities.maxStatePlusLongestQuestionTokens &&
        Number.isSafeInteger(capabilities.timeoutMs) &&
        capabilities.timeoutMs > 0 &&
        capabilities.timeoutMs <= 2_147_483_647
    );
};

const validCertificateCapabilities = (binding: CertificateBinding) =>
    validCertificateCapabilityIdentity(binding) &&
    validCertificateRetry(binding) &&
    validCertificateBudget(binding);

const customDefinitionIssues = (
    binding: CertificateBinding,
    definition: NonNullable<CertificateBinding["definition"]>,
) => {
    const issues = [
        ...(definition.origin === "user-config"
            ? []
            : ["custom provider origin is invalid"]),
        ...(certificateHasKeys(
            definition,
            ["origin", "baseUrl", "headerNames", "definitionHash"],
            ["envKey"],
        )
            ? []
            : ["custom provider definition shape is invalid"]),
        ...(validCertificateBaseUrl(definition.baseUrl)
            ? []
            : ["custom provider base URL is invalid"]),
        ...(validCertificateHeaders(binding)
            ? []
            : ["custom provider header names are invalid"]),
        ...(definition.envKey === undefined ||
        /^[A-Za-z_][A-Za-z0-9_]*$/u.test(definition.envKey)
            ? []
            : ["custom provider credential variable name is invalid"]),
    ];
    return issues;
};

const customIdentityIssues = (binding: CertificateBinding) => [
    ...(/^custom-provider:[a-z][a-z0-9_-]{0,63}$/u.test(binding.providerId) &&
    /^custom-model:[a-z][a-z0-9_-]{0,63}$/u.test(binding.modelId)
        ? []
        : ["custom provider identity namespace is invalid"]),
    ...(validCertificateModelName(binding.requestModel) &&
    validCertificateResponseModel(binding)
        ? []
        : ["custom provider response model rule is invalid"]),
    ...(validCertificateCapabilities(binding)
        ? []
        : ["custom provider capabilities are invalid"]),
];

const customDefinitionHashIssues = (binding: CertificateBinding) => {
    const { definition, ...publicBinding } = binding;
    if (definition === undefined)
        return ["custom provider definition evidence is missing"];
    const { definitionHash, ...publicDefinition } = definition;
    const definitionHashMatches =
        /^[a-f0-9]{64}$/u.test(definitionHash) &&
        digest({ binding: publicBinding, definition: publicDefinition }) ===
            definitionHash;
    return [
        ...(definitionHashMatches
            ? []
            : ["custom provider definition hash differs"]),
    ];
};

/** Independently validates the custom binding embedded in a version 3 certificate. */
export const customBindingIssues = (binding: CertificateBinding) => {
    if (binding.definition === undefined)
        return ["custom provider definition evidence is missing"];
    return [
        ...customDefinitionIssues(binding, binding.definition),
        ...customIdentityIssues(binding),
        ...customDefinitionHashIssues(binding),
    ];
};
