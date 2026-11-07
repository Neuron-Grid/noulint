import { resolveApiUrl } from "@/src/config/api-config.ts";

import type { CustomProviderConfiguration } from "@/src/config/model.ts";

export type { CustomProviderConfiguration } from "@/src/config/model.ts";

export type UserConfiguration = {
    version: 1;
    model_provider: string;
    model: string;
    model_providers: Readonly<Record<string, CustomProviderConfiguration>>;
    exclude?: readonly string[];
};

const DEFAULTS = {
    context_window_tokens: 64_000,
    context_safety_margin_tokens: 16_000,
    max_input_bytes: 48_000,
    max_state_plus_longest_question_tokens: 32_000,
    state_question_safety_margin_tokens: 8_000,
    max_body_bytes: 1_048_576,
    max_response_bytes: 1_048_576,
    timeout_ms: 30_000,
} as const;

const ROOT_KEYS = [
    "version",
    "model_provider",
    "model",
    "model_providers",
    "exclude",
];
const PROVIDER_KEYS = [
    "base_url",
    "model",
    "env_key",
    "response_model",
    "http_headers",
    "env_http_headers",
    "readiness",
    ...Object.keys(DEFAULTS),
    "max_questions",
];
const RESERVED_HEADERS = new Set([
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

const invalid = (reason: string) =>
    new Error(`Invalid user configuration: ${reason}.`);
const isRecord = (value: unknown): value is Record<string, unknown> => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
    }
    try {
        const prototype = Object.getPrototypeOf(value);
        return prototype === Object.prototype || prototype === null;
    } catch {
        return false;
    }
};
const exactKeys = (
    value: Record<string, unknown>,
    allowed: readonly string[],
) => Object.keys(value).every((key) => allowed.includes(key));
const validId = (value: unknown): value is string =>
    typeof value === "string" && /^[a-z][a-z0-9_-]{0,63}$/u.test(value);
const validEnvName = (value: unknown): value is string =>
    typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(value);
const validModel = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    value.trim() === value &&
    !/[\p{Cc}]/u.test(value);
const positiveSafeInteger = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const parseHeaderValue = (value: unknown, field: string) => {
    if (typeof value !== "string")
        throw invalid(`${field} values must be strings`);
    if (
        value.length === 0 ||
        value.trim() !== value ||
        /[^\x20-\x7E]/u.test(value)
    ) {
        throw invalid(`${field} values must be nonempty printable ASCII`);
    }
    return value;
};

const HEADER_VALUE_PARSERS = {
    http_headers: (value: unknown) => parseHeaderValue(value, "http_headers"),
    env_http_headers: (value: unknown) => {
        if (!validEnvName(value)) {
            throw invalid(
                "env_http_headers values must be environment variable names",
            );
        }
        return value;
    },
} as const;

type HeaderField = keyof typeof HEADER_VALUE_PARSERS;

const parseHeader = (
    name: string,
    headerValue: unknown,
    field: HeaderField,
) => {
    const normalizedName = name.toLowerCase();
    if (
        !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name) ||
        RESERVED_HEADERS.has(normalizedName) ||
        normalizedName.startsWith("proxy-")
    ) {
        throw invalid(`${field} contains a disallowed header name`);
    }
    const normalizedValue = HEADER_VALUE_PARSERS[field](headerValue);
    return [normalizedName, normalizedValue] as const;
};

const parseHeaders = (value: unknown, field: HeaderField) => {
    if (!isRecord(value)) throw invalid(`${field} must be a header map`);
    const headers: [string, string][] = [];
    const names = new Set<string>();
    for (const [name, entryValue] of Object.entries(value)) {
        const [normalizedName, headerValue] = parseHeader(
            name,
            entryValue,
            field,
        );
        if (names.has(normalizedName)) {
            throw invalid("header names must be unique regardless of case");
        }
        names.add(normalizedName);
        headers.push([normalizedName, headerValue]);
    }
    return Object.fromEntries(headers);
};

/** Validates expanded runtime headers and returns lowercase, duplicate-free names. */
export const validateCustomHeaders = (value: unknown) =>
    parseHeaders(value, "http_headers");

/** Validates a resolved token with the same printable header-value rule. */
export const validateCustomHeaderValue = (value: unknown) =>
    parseHeaderValue(value, "provider credential");

const parseExactResponseModel = (value: Record<string, unknown>) => {
    const model = value["model"];
    if (!exactKeys(value, ["match", "model"]) || !validModel(model)) {
        throw invalid("response_model exact form requires only a valid model");
    }
    return { match: "exact" as const, model };
};

const parsePrefixResponseModel = (value: Record<string, unknown>) => {
    const prefix = value["prefix"];
    if (!exactKeys(value, ["match", "prefix"]) || !validModel(prefix)) {
        throw invalid(
            "response_model prefix form requires only a valid prefix",
        );
    }
    return { match: "prefix" as const, prefix };
};

const RESPONSE_MODEL_PARSERS = {
    exact: parseExactResponseModel,
    prefix: parsePrefixResponseModel,
} as const;

const parseResponseModel = (value: unknown, model: string) => {
    if (value === undefined) return { match: "exact" as const, model };
    if (!isRecord(value)) throw invalid("response_model must be a table");
    const match = value["match"];
    if (
        typeof match !== "string" ||
        !Object.hasOwn(RESPONSE_MODEL_PARSERS, match)
    ) {
        throw invalid("response_model match must be exact or prefix");
    }
    return RESPONSE_MODEL_PARSERS[match as keyof typeof RESPONSE_MODEL_PARSERS](
        value,
    );
};

const READINESS_ELIGIBILITIES = {
    baseline: "baseline",
    "experimental-opt-in": "experimental-opt-in",
} as const;

const parseReadiness = (value: unknown) => {
    if (value === undefined) return "experimental-opt-in" as const;
    if (!isRecord(value) || !exactKeys(value, ["eligibility"])) {
        throw invalid(
            "readiness may only declare baseline or experimental-opt-in eligibility",
        );
    }
    const eligibility = value["eligibility"];
    if (
        typeof eligibility !== "string" ||
        !Object.hasOwn(READINESS_ELIGIBILITIES, eligibility)
    ) {
        throw invalid(
            "readiness may only declare baseline or experimental-opt-in eligibility",
        );
    }
    return READINESS_ELIGIBILITIES[
        eligibility as keyof typeof READINESS_ELIGIBILITIES
    ];
};

const parsePositiveBudgets = (value: Record<string, unknown>) => {
    const numbers: Record<keyof typeof DEFAULTS, number> = { ...DEFAULTS };
    for (const key of [
        "context_window_tokens",
        "max_input_bytes",
        "max_state_plus_longest_question_tokens",
        "max_body_bytes",
        "max_response_bytes",
        "timeout_ms",
    ] as const) {
        const supplied = value[key];
        if (supplied === undefined) continue;
        if (!positiveSafeInteger(supplied)) {
            throw invalid(`${key} must be a positive safe integer`);
        }
        numbers[key] = supplied;
    }
    if (numbers.timeout_ms > 2_147_483_647) {
        throw invalid("timeout_ms exceeds the timer limit");
    }
    return numbers;
};

const parseSafetyMargins = (value: Record<string, unknown>) => {
    const context = value["context_safety_margin_tokens"];
    const state = value["state_question_safety_margin_tokens"];
    for (const [name, margin] of [
        ["context_safety_margin_tokens", context],
        ["state_question_safety_margin_tokens", state],
    ] as const) {
        if (
            margin !== undefined &&
            (typeof margin !== "number" ||
                !Number.isSafeInteger(margin) ||
                margin < 0)
        ) {
            throw invalid(`${name} must be a nonnegative safe integer`);
        }
    }
    return {
        context_safety_margin_tokens:
            typeof context === "number"
                ? context
                : DEFAULTS.context_safety_margin_tokens,
        state_question_safety_margin_tokens:
            typeof state === "number"
                ? state
                : DEFAULTS.state_question_safety_margin_tokens,
    };
};

const parseBudgets = (value: Record<string, unknown>) => {
    const numbers = parsePositiveBudgets(value);
    const margins = parseSafetyMargins(value);
    if (
        margins.context_safety_margin_tokens >= numbers.context_window_tokens ||
        margins.state_question_safety_margin_tokens >=
            numbers.max_state_plus_longest_question_tokens
    ) {
        throw invalid(
            "safety margins must be smaller than their corresponding limits",
        );
    }
    const maxQuestions = value["max_questions"];
    if (maxQuestions !== undefined && !positiveSafeInteger(maxQuestions)) {
        throw invalid("max_questions must be a positive safe integer");
    }
    return { ...numbers, ...margins, max_questions: maxQuestions ?? null };
};

const parseBaseUrl = (value: unknown) => {
    if (typeof value !== "string")
        throw invalid("provider base_url must be a string");
    try {
        return resolveApiUrl(value);
    } catch {
        throw invalid("provider base_url must be a valid HTTPS URL");
    }
};

const parseProvider = (value: unknown) => {
    if (!isRecord(value) || !exactKeys(value, PROVIDER_KEYS)) {
        throw invalid("provider definitions must be tables with known keys");
    }
    const baseUrl = parseBaseUrl(value["base_url"]);
    if (!validModel(value["model"])) {
        throw invalid("provider model must be a valid string");
    }
    if (value["env_key"] !== undefined && !validEnvName(value["env_key"])) {
        throw invalid("env_key must be an environment variable name");
    }
    const httpHeaders = parseHeaders(
        value["http_headers"] === undefined ? {} : value["http_headers"],
        "http_headers",
    );
    const envHttpHeaders = parseHeaders(
        value["env_http_headers"] === undefined
            ? {}
            : value["env_http_headers"],
        "env_http_headers",
    );
    if (
        Object.keys(httpHeaders).some((name) =>
            Object.hasOwn(envHttpHeaders, name),
        )
    ) {
        throw invalid("static and environment header names must be unique");
    }
    return {
        base_url: baseUrl,
        model: value["model"],
        ...(value["env_key"] === undefined
            ? {}
            : { env_key: value["env_key"] }),
        response_model: parseResponseModel(
            value["response_model"],
            value["model"],
        ),
        http_headers: httpHeaders,
        env_http_headers: envHttpHeaders,
        readiness: { eligibility: parseReadiness(value["readiness"]) },
        ...parseBudgets(value),
    } satisfies CustomProviderConfiguration;
};

const RESERVED_PROVIDER_IDS = new Set(["typesafe", "cloudflare"]);

const BUILT_IN_PROVIDER_MODELS: Readonly<
    Record<string, { models: readonly string[]; message: string }>
> = {
    typesafe: {
        models: ["jev"],
        message: "typesafe supports the jev model ID",
    },
    cloudflare: {
        models: ["clef", "clef-flash"],
        message: "cloudflare supports the clef and clef-flash model IDs",
    },
};

const parseProviders = (value: unknown) => {
    if (!isRecord(value)) throw invalid("model_providers must be a table");
    const providers: Record<string, CustomProviderConfiguration> = {};
    for (const [id, definition] of Object.entries(value)) {
        if (!validId(id) || RESERVED_PROVIDER_IDS.has(id)) {
            throw invalid(
                "model_providers contains a reserved or invalid provider ID",
            );
        }
        providers[id] = parseProvider(definition);
    }
    return providers;
};

const validateSelectedModel = (
    provider: string,
    model: string,
    providers: Record<string, CustomProviderConfiguration>,
) => {
    const builtIn = BUILT_IN_PROVIDER_MODELS[provider];
    if (builtIn !== undefined) {
        if (!builtIn.models.includes(model)) throw invalid(builtIn.message);
        return;
    }
    if (!Object.hasOwn(providers, provider)) {
        throw invalid("selected custom provider is not defined");
    }
};

/** Resolves only the selected provider's declared environment values. */
export const resolveCustomProviderCredentials = (
    definition: CustomProviderConfiguration,
    environment: NodeJS.ProcessEnv,
) => {
    let bearerToken: string | undefined;
    if (definition.env_key !== undefined) {
        const value = environment[definition.env_key];
        if (value === undefined || value.length === 0) {
            throw new Error("A configured provider credential is missing.");
        }
        bearerToken = parseHeaderValue(value, "provider credential");
    }
    const headers: [string, string][] = Object.entries(definition.http_headers);
    for (const [name, variable] of Object.entries(
        definition.env_http_headers,
    )) {
        const value = environment[variable];
        if (value === undefined) {
            throw new Error("A configured provider header value is missing.");
        }
        headers.push([name, parseHeaderValue(value, "provider header")]);
    }
    return {
        ...(bearerToken === undefined ? {} : { bearerToken }),
        headers: Object.fromEntries(headers),
    };
};

const parseExclusions = (value: unknown) => {
    if (value === undefined) return undefined;
    if (
        !Array.isArray(value) ||
        value.some((path) => typeof path !== "string")
    ) {
        throw invalid("exclude must be an array of paths");
    }
    return value.map((path: string) => path);
};

/** Validates and normalizes the strict TOML user configuration shape. */
export const parseUserConfiguration = (value: unknown) => {
    if (!isRecord(value) || !exactKeys(value, ROOT_KEYS)) {
        throw invalid(
            "root must contain only version, model_provider, model, and model_providers",
        );
    }
    if (value["version"] !== 1) throw invalid("version must be 1");
    if (!validId(value["model_provider"]) || !validId(value["model"])) {
        throw invalid("model_provider and model must be lowercase IDs");
    }
    const selectedProvider = value["model_provider"];
    const selectedModel = value["model"];
    const modelProviders = parseProviders(
        value["model_providers"] === undefined ? {} : value["model_providers"],
    );
    validateSelectedModel(selectedProvider, selectedModel, modelProviders);
    const exclusionPaths = parseExclusions(value["exclude"]);
    return {
        version: 1 as const,
        model_provider: selectedProvider,
        model: selectedModel,
        model_providers: modelProviders,
        ...(exclusionPaths === undefined ? {} : { exclude: exclusionPaths }),
    } satisfies UserConfiguration;
};
