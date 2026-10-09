import { APIError, APITimeoutError, TypeSafeClient } from "@typesafe-ai/sdk";

import { resolveApiUrl } from "@/src/config/api-config.ts";
import { reviewUsageForObservations } from "@/src/review/usage.ts";
import {
    InputLimitError,
    ProviderUsageError,
    validateDecisionResponse,
} from "@/src/review/decision.ts";
import type {
    EvaluateDecision,
    Fetch,
    TypeSafeClientOptions,
} from "@/src/type/review/request.ts";
import type { ReviewUsageObservation } from "@/src/type/review/response.ts";

const isTokenLimitError = (error: unknown) => {
    if (!(error instanceof APIError) || error.status !== 400) {
        return false;
    }
    const { body } = error;
    if (typeof body !== "object" || body === null || !("detail" in body)) {
        return false;
    }
    const { detail } = body;
    return (
        typeof detail === "object" &&
        detail !== null &&
        "error_type" in detail &&
        detail.error_type === "max_tokens_exceeded"
    );
};

/**
 * Creates the TypeSafe evaluator with SDK retry/timeout defaults and no SDK logging.
 * @param options Explicit credentials, optional HTTPS endpoint and HTTP transport.
 * @returns An evaluator yielding validated ReviewResult data. InputLimitError permits
 * lossless partitioning; ProviderUsageError retains sanitized transport usage on failures.
 */
export const createTypeSafeEvaluator = ({ apiKey, apiUrl, fetch }: TypeSafeClientOptions) => {
    const baseURL = resolveApiUrl(apiUrl);
    const requestFetch: Fetch = fetch ?? ((input, init) => globalThis.fetch(input, init));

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
                    const result = await requestFetch(request, { ...init, redirect: "error" });
                    attempts[attemptIndex] = { stage, kind: "integrity", status: result.status };
                    return result;
                },
                logLevel: "off",
            });
            response = await client.systemOne({ state: input.state, questions: input.questions });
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
            const message = error instanceof Error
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
