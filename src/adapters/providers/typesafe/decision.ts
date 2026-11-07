import { APIError, APITimeoutError, TypeSafeClient } from "@typesafe-ai/sdk";
import { parseDecisionResponse } from "@/src/adapters/decision.ts";
import type {
    EvaluateDecision,
    Fetch,
    TypeSafeClientOptions,
} from "@/src/adapters/providers/options.ts";
import { resolveSystemOneBinding } from "@/src/adapters/providers/system-one/catalog.ts";
import { captureGlobalFetch } from "@/src/adapters/providers/system-one/http.ts";
import { isTokenLimitPayload } from "@/src/adapters/providers/typesafe/input-limit.ts";
import {
    InputLimitError,
    ProviderUsageError,
} from "@/src/audit/provider-errors.ts";
import { reviewUsageForObservations } from "@/src/audit/usage.ts";
import type { ReviewUsageObservation } from "@/src/audit/usage-model.ts";
import { resolveApiUrl } from "@/src/config/api-config.ts";
import { settle } from "@/src/shared/async.ts";

const isTokenLimitError = (error: unknown) =>
    error instanceof APIError && isTokenLimitPayload(error.status, error.body);

/** An attempt's start, or the HTTP status that completed it. */
type AttemptEvent =
    | { kind: "started"; stage: string }
    | { kind: "completed"; stage: string; status: number };

/**
 * A transport for the SDK that logs every attempt's start before it is sent
 * and its status when a response arrives.
 */
const recordingFetch =
    (requestFetch: Fetch, events: AttemptEvent[]): Fetch =>
    async (request, init) => {
        const stage = `typesafe-attempt-${
            events.filter(({ kind }) => kind === "started").length + 1
        }`;
        events.push({ kind: "started", stage });
        const result = await requestFetch(request, {
            ...init,
            redirect: "error",
        });
        events.push({ kind: "completed", stage, status: result.status });
        return result;
    };

const completedStatus = (events: readonly AttemptEvent[], stage: string) =>
    events.flatMap((event) =>
        event.kind === "completed" && event.stage === stage
            ? [event.status]
            : [],
    )[0] ?? 0;

/** One observation per started attempt; an attempt that never completed has status 0. */
const attemptsFrom = (
    events: readonly AttemptEvent[],
): ReviewUsageObservation[] =>
    events.flatMap((event) =>
        event.kind === "started"
            ? [
                  {
                      stage: event.stage,
                      kind: "integrity" as const,
                      status: completedStatus(events, event.stage),
                  },
              ]
            : [],
    );

/** The sanitized failure for an SDK error, carrying every recorded attempt. */
const sdkFailure = (
    error: unknown,
    usage: readonly ReviewUsageObservation[],
) => {
    if (isTokenLimitError(error)) return new InputLimitError(usage);
    if (error instanceof APITimeoutError)
        return new ProviderUsageError(
            "TypeSafe request timed out. Raw error details are omitted.",
            usage,
        );
    if (error instanceof APIError)
        return new ProviderUsageError(
            `TypeSafe request failed (HTTP ${error.status}). Raw error details are omitted.`,
            usage,
        );
    return new ProviderUsageError(
        "TypeSafe request failed. Raw error details are omitted.",
        usage,
    );
};

/** Validates the SDK response; a validation failure keeps its reason and the attempts. */
const validatedResponse = (
    response: unknown,
    expectedIds: readonly string[],
    attempts: readonly ReviewUsageObservation[],
) => {
    const parsed = parseDecisionResponse(response, expectedIds);
    if (!parsed.ok) throw new ProviderUsageError(parsed.reason, [...attempts]);
    return parsed.result;
};

/**
 * Creates the TypeSafe evaluator with the registered Jev model alias,
 * SDK retry/timeout defaults, and no SDK logging.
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
    const binding = resolveSystemOneBinding("jev", { providerId: "typesafe" });
    const requestFetch: Fetch = fetch ?? captureGlobalFetch();

    const evaluate: EvaluateDecision = async (input) => {
        const events: AttemptEvent[] = [];
        const sent = await settle(() =>
            new TypeSafeClient({
                apiKey,
                baseURL,
                defaultModel: binding.requestModel,
                fetch: recordingFetch(requestFetch, events),
                logLevel: "off",
            }).systemOne({ state: input.state, questions: input.questions }),
        );
        const attempts = attemptsFrom(events);
        if (!sent.ok) throw sdkFailure(sent.error, attempts);
        if (attempts.length === 0) {
            throw new ProviderUsageError(
                "TypeSafe response completed without an observed HTTP request.",
            );
        }
        const result = validatedResponse(
            sent.value,
            Object.keys(input.questions),
            attempts,
        );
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
