import { APIError, APITimeoutError, TypeSafeClient } from "@typesafe-ai/sdk";

import { resolveApiUrl } from "@/src/config/api-config.ts";
import { InputLimitError, validateDecisionResponse } from "@/src/review/decision.ts";
import type {
    EvaluateDecision,
    Fetch,
    TypeSafeClientOptions,
} from "@/src/type/review/request.ts";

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
 * lossless partitioning; other failures are Errors without raw provider details.
 */
export const createTypeSafeEvaluator = ({ apiKey, apiUrl, fetch }: TypeSafeClientOptions) => {
    const requestFetch: Fetch = fetch ?? ((input, init) => globalThis.fetch(input, init));
    const client = new TypeSafeClient({
        apiKey,
        baseURL: resolveApiUrl(apiUrl),
        defaultModel: "jev-latest",
        fetch: (input, init) => requestFetch(input, { ...init, redirect: "error" }),
        logLevel: "off",
    });

    const evaluate: EvaluateDecision = async (input) => {
        const expectedIds = Object.keys(input.questions);
        let response: unknown;
        try {
            response = await client.systemOne({ state: input.state, questions: input.questions });
        } catch (error) {
            if (isTokenLimitError(error)) {
                throw new InputLimitError();
            }
            if (error instanceof APITimeoutError) {
                throw new Error("TypeSafe request timed out. Raw error details are omitted.");
            }
            if (error instanceof APIError) {
                throw new Error(`TypeSafe request failed (HTTP ${error.status}). Raw error details are omitted.`);
            }
            throw new Error("TypeSafe request failed. Raw error details are omitted.");
        }
        return validateDecisionResponse(response, expectedIds);
    };
    return evaluate;
};
