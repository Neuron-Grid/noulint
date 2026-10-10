import { APIError, APITimeoutError, TypeSafeClient } from "@typesafe-ai/sdk";
import { resolveApiUrl } from "@/src/config/api-config.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import {
    InputLimitError,
    ProviderUsageError,
    validateDecisionResponse,
} from "@/src/review/decision.ts";
import { parseStrictJson } from "@/src/review/providers/strict-json.ts";
import {
    cloneAndFreezeSystemOneValue,
    hashSystemOneRequest,
    normalizeSystemOneResponse,
    reportedUsageFrom,
    SystemOneInputLimitError,
    SystemOneProviderError,
    validateSystemOneRequest,
} from "@/src/review/providers/system-one/core.ts";
import {
    fetchSystemOneResponse,
    systemOneRetryDelayMs,
    waitForSystemOneRetry,
} from "@/src/review/providers/system-one/http.ts";
import { reviewUsageForObservations } from "@/src/review/usage.ts";
import type {
    EvaluateDecision,
    Fetch,
    TypeSafeClientOptions,
} from "@/src/type/review/request.ts";
import type { ReviewUsageObservation } from "@/src/type/review/response.ts";
import type {
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProvider,
    SystemOneProviderModelBinding,
    SystemOneRequest,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";
import { SYSTEM_ONE_PROVIDER_DEFINITIONS } from "./system-one/catalog.ts";

const isTokenLimitPayload = (status: number, body: unknown) => {
    if (
        status !== 400 ||
        typeof body !== "object" ||
        body === null ||
        !("detail" in body)
    )
        return false;
    const { detail } = body;
    return (
        typeof detail === "object" &&
        detail !== null &&
        "error_type" in detail &&
        detail.error_type === "max_tokens_exceeded"
    );
};

const isTokenLimitError = (error: unknown) =>
    error instanceof APIError && isTokenLimitPayload(error.status, error.body);

/**
 * Creates the TypeSafe evaluator with SDK retry/timeout defaults and no SDK logging.
 * @param options Explicit credentials, optional HTTPS endpoint and HTTP transport.
 * @returns An evaluator yielding validated ReviewResult data. InputLimitError permits
 * lossless partitioning; ProviderUsageError retains sanitized transport usage on failures.
 */
export const createTypeSafeEvaluator = ({
    apiKey,
    apiUrl,
    fetch,
}: TypeSafeClientOptions) => {
    const baseURL = resolveApiUrl(apiUrl);
    const requestFetch: Fetch =
        fetch ?? ((input, init) => globalThis.fetch(input, init));

    const evaluate: EvaluateDecision = async (input) => {
        const expectedIds = Object.keys(input.questions);
        const attempts: ReviewUsageObservation[] = [];
        let response: unknown;
        try {
            const client = new TypeSafeClient({
                apiKey,
                baseURL,
                defaultModel: "jev-latest",
                fetch: async (request, init) => {
                    const stage = `typesafe-attempt-${attempts.length + 1}`;
                    const attemptIndex = attempts.length;
                    attempts.push({ stage, kind: "integrity", status: 0 });
                    const result = await requestFetch(request, {
                        ...init,
                        redirect: "error",
                    });
                    attempts[attemptIndex] = {
                        stage,
                        kind: "integrity",
                        status: result.status,
                    };
                    return result;
                },
                logLevel: "off",
            });
            response = await client.systemOne({
                state: input.state,
                questions: input.questions,
            });
        } catch (error) {
            const usage = [...attempts];
            if (isTokenLimitError(error)) {
                throw new InputLimitError(usage);
            }
            if (error instanceof APITimeoutError) {
                throw new ProviderUsageError(
                    "TypeSafe request timed out. Raw error details are omitted.",
                    usage,
                );
            }
            if (error instanceof APIError) {
                throw new ProviderUsageError(
                    `TypeSafe request failed (HTTP ${error.status}). Raw error details are omitted.`,
                    usage,
                );
            }
            throw new ProviderUsageError(
                "TypeSafe request failed. Raw error details are omitted.",
                usage,
            );
        }

        if (attempts.length === 0) {
            throw new ProviderUsageError(
                "TypeSafe response completed without an observed HTTP request.",
            );
        }
        let result: ReturnType<typeof validateDecisionResponse>;
        try {
            result = validateDecisionResponse(response, expectedIds);
        } catch (error) {
            const message =
                error instanceof Error
                    ? error.message
                    : "TypeSafe response validation failed. Raw provider response details are omitted.";
            throw new ProviderUsageError(message, [...attempts]);
        }
        return {
            ...result,
            usageBreakdown: reviewUsageForObservations([
                ...attempts.slice(0, -1),
                {
                    stage: "actual",
                    kind: "evaluation",
                    inputTokens: result.usage.input_tokens,
                    outputTokens: result.usage.output_tokens,
                },
            ]),
        };
    };
    return evaluate;
};

export type TypeSafeSystemOneOptions = TypeSafeClientOptions & {
    binding: SystemOneProviderModelBinding;
};

/** Creates the canonical pinned Jev provider with bounded transport and retry accounting.
 * @param options TypeSafe API credentials, selected provider/model binding, optional endpoint, and optional fetch transport.
 */
export const createTypeSafeSystemOneProvider = (
    options: TypeSafeSystemOneOptions,
) => {
    const baseURL = resolveApiUrl(options.apiUrl);
    const providerEndpoint = new URL(
        SYSTEM_ONE_PROVIDER_DEFINITIONS.typesafe.endpoint,
    );
    const endpoint = `${baseURL}${providerEndpoint.pathname}`;
    const requestFetch =
        options.fetch ??
        ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
    const binding = cloneAndFreezeSystemOneValue(options.binding);
    if (binding.providerId !== "typesafe" || binding.modelId !== "jev") {
        throw new Error(
            "TypeSafe adapter received an unsupported provider/model binding.",
        );
    }
    const capabilities = binding.capabilities;
    const requestedModel = binding.requestModel;
    const provider: SystemOneProvider = {
        providerId: "typesafe",
        getCapabilities: async (modelId: SystemOneModelId) => {
            if (modelId !== binding.modelId)
                throw new Error(
                    "TypeSafe does not provide the requested System One model.",
                );
            return capabilities;
        },
        evaluate: async (
            request: SystemOneRequest,
            context: SystemOneEvaluationContext,
        ) => {
            validateSystemOneRequest(request, capabilities, context);
            const stableRequest = cloneAndFreezeSystemOneValue(request);
            const stableContext = cloneAndFreezeSystemOneValue(context);
            validateSystemOneRequest(
                stableRequest,
                capabilities,
                stableContext,
            );
            const budget = assessSystemOneRequestBudget(stableRequest, binding);
            if (!budget.admitted)
                throw new SystemOneInputLimitError(
                    `Local request budget exceeded: ${budget.reasons.join(", ")}.`,
                    [],
                );
            const body = JSON.stringify({
                model: requestedModel,
                state: stableRequest.state,
                questions: stableRequest.questions,
            });
            const hashes = hashSystemOneRequest(
                stableRequest,
                stableContext.modelId,
            );
            const usagePhase = stableContext.usagePhase ?? "evaluation";
            const maxAttempts =
                usagePhase === "conformance"
                    ? 1
                    : capabilities.retry.maxAttempts;
            const usage: SystemOneUsageAttempt[] = [];

            for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
                let httpStatus = 0;
                let headers = new Headers();
                let reportedUsage: ReturnType<typeof reportedUsageFrom>;
                try {
                    const response = await fetchSystemOneResponse(
                        requestFetch,
                        endpoint,
                        {
                            method: "POST",
                            headers: {
                                Authorization: `Bearer ${options.apiKey}`,
                                "Content-Type": "application/json",
                                Accept: "application/json",
                            },
                            body,
                        },
                        capabilities,
                    );
                    httpStatus = response.status;
                    headers = response.headers;
                    let payload: unknown;
                    try {
                        const text = new TextDecoder("utf-8", {
                            fatal: true,
                        }).decode(response.bytes);
                        payload = parseStrictJson(text);
                    } catch {
                        if (response.ok)
                            throw new Error(
                                "TypeSafe returned invalid UTF-8 or JSON.",
                            );
                        payload = undefined;
                    }
                    reportedUsage = reportedUsageFrom(payload);
                    if (!response.ok) {
                        const willRetry =
                            capabilities.retry.statuses.some(
                                (retryStatus) => retryStatus === httpStatus,
                            ) && attempt < maxAttempts;
                        usage.push({
                            phase: usagePhase,
                            attempt,
                            retry: attempt > 1,
                            outcome: "failed",
                            httpStatus,
                            usage: reportedUsage ?? { unit: "unknown" },
                        });
                        if (willRetry) {
                            await waitForSystemOneRetry(
                                systemOneRetryDelayMs(
                                    headers,
                                    attempt,
                                    capabilities.retry,
                                ),
                            );
                            continue;
                        }
                        if (isTokenLimitPayload(httpStatus, payload)) {
                            throw new SystemOneInputLimitError(
                                "TypeSafe rejected the request as over its input limit.",
                                usage,
                            );
                        }
                        throw new SystemOneProviderError(
                            `TypeSafe request failed (HTTP ${httpStatus}).`,
                            usage,
                        );
                    }

                    const normalized = normalizeSystemOneResponse(
                        payload,
                        stableRequest,
                        binding.responseModel,
                    );
                    usage.push({
                        phase: usagePhase,
                        attempt,
                        retry: attempt > 1,
                        outcome: "succeeded",
                        httpStatus,
                        usage: normalized.usage,
                    });
                    return {
                        providerId: "typesafe",
                        modelId: stableContext.modelId,
                        requestedModel,
                        reportedModel: normalized.reportedModel,
                        capabilityVersion: capabilities.capabilityVersion,
                        questionIds: Object.keys(stableRequest.questions),
                        answers: normalized.answers,
                        usage,
                        hashes,
                        context: stableContext,
                    };
                } catch (error) {
                    if (error instanceof SystemOneProviderError) throw error;
                    const status =
                        error instanceof Error &&
                        "status" in error &&
                        typeof error.status === "number"
                            ? error.status
                            : httpStatus;
                    const willRetry =
                        capabilities.retry.statuses.some(
                            (retryStatus) => retryStatus === status,
                        ) && attempt < maxAttempts;
                    usage.push({
                        phase: usagePhase,
                        attempt,
                        retry: attempt > 1,
                        outcome: status === 0 ? "unknown" : "failed",
                        httpStatus: status,
                        usage: reportedUsage ?? { unit: "unknown" },
                    });
                    if (willRetry) {
                        await waitForSystemOneRetry(
                            systemOneRetryDelayMs(
                                headers,
                                attempt,
                                capabilities.retry,
                            ),
                        );
                        continue;
                    }
                    throw new SystemOneProviderError(
                        status === 0
                            ? "TypeSafe request failed or timed out."
                            : `TypeSafe response was invalid (HTTP ${status}).`,
                        usage,
                    );
                }
            }
            throw new SystemOneProviderError(
                "TypeSafe retry budget was exhausted.",
                usage,
            );
        },
    };
    return provider;
};
