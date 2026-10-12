import { parseStrictJson } from "@/src/review/providers/strict-json.ts";
import {
    SystemOneInputLimitError,
    SystemOneProviderError,
} from "@/src/review/providers/system-one/errors.ts";
import {
    fetchSystemOneResponse,
    systemOneRetryDelayMs,
} from "@/src/review/providers/system-one/http.ts";
import type { Fetch } from "@/src/type/review/request.ts";
import type {
    ModelCapabilities,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";

type AttemptUsage = SystemOneUsageAttempt["usage"];

/**
 * One provider's POST exchange. The adapter supplies its endpoint, credential,
 * wire body, and how to read usage and accept a successful payload; attempt
 * accounting, bounded retries, and failure classification are shared.
 */
export type SystemOneExchange<Accepted> = {
    /** Provider name used in failure messages. */
    providerName: string;
    url: string;
    bearerToken: string;
    body: string;
    usagePhase: SystemOneUsageAttempt["phase"];
    capabilities: Pick<
        ModelCapabilities,
        "retry" | "timeoutMs" | "maxResponseBytes"
    >;
    fetch: Fetch;
    /** Waits between attempts; supplied by the adapter that owns the timer. */
    wait: (delayMs: number) => Promise<void>;
    /** Provider-reported usage, if the payload carries any. */
    usageFrom: (payload: unknown) => AttemptUsage | undefined;
    /** A message when a final non-OK response rejects the input as too large. */
    inputLimitMessage: (httpStatus: number, payload: unknown) => string | null;
    /** Validates and normalizes a successful payload; throwing marks the response invalid. */
    accept: (payload: unknown) => { usage: AttemptUsage; value: Accepted };
};

/** Decodes a strict UTF-8 JSON body; an OK response must decode, an error response may not. */
const decodePayload = (
    response: { ok: boolean; bytes: Uint8Array },
    providerName: string,
): unknown => {
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(
            response.bytes,
        );
        return parseStrictJson(text);
    } catch {
        if (response.ok)
            throw new Error(`${providerName} returned invalid UTF-8 or JSON.`);
        return undefined;
    }
};

const statusOf = (error: unknown, fallback: number) =>
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number"
        ? error.status
        : fallback;

/**
 * Sends one request with bounded retries. Every attempt, including failed and
 * unknown ones, is recorded with its usage; a final failure throws a provider
 * error that carries the complete attempt ledger. Conformance is never retried.
 */
export const exchangeSystemOneRequest = async <Accepted>(
    exchange: SystemOneExchange<Accepted>,
): Promise<{ value: Accepted; usage: SystemOneUsageAttempt[] }> => {
    const { capabilities, providerName, usagePhase } = exchange;
    const maxAttempts =
        usagePhase === "conformance" ? 1 : capabilities.retry.maxAttempts;
    const usage: SystemOneUsageAttempt[] = [];
    const record = (
        attempt: number,
        outcome: SystemOneUsageAttempt["outcome"],
        httpStatus: number,
        attemptUsage: AttemptUsage | undefined,
    ) =>
        usage.push({
            phase: usagePhase,
            attempt,
            retry: attempt > 1,
            outcome,
            httpStatus,
            usage: attemptUsage ?? { unit: "unknown" },
        });
    const retries = (httpStatus: number, attempt: number) =>
        capabilities.retry.statuses.some(
            (retryStatus) => retryStatus === httpStatus,
        ) && attempt < maxAttempts;
    const waitAfter = (headers: Headers, attempt: number) =>
        exchange.wait(
            systemOneRetryDelayMs(headers, attempt, capabilities.retry),
        );

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        let httpStatus = 0;
        let headers = new Headers();
        let reportedUsage: AttemptUsage | undefined;
        try {
            const response = await fetchSystemOneResponse(
                exchange.fetch,
                exchange.url,
                {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${exchange.bearerToken}`,
                        "Content-Type": "application/json",
                        Accept: "application/json",
                    },
                    body: exchange.body,
                },
                capabilities,
            );
            httpStatus = response.status;
            headers = response.headers;
            const payload = decodePayload(response, providerName);
            reportedUsage = exchange.usageFrom(payload);
            if (!response.ok) {
                record(attempt, "failed", httpStatus, reportedUsage);
                if (retries(httpStatus, attempt)) {
                    await waitAfter(headers, attempt);
                    continue;
                }
                const inputLimit = exchange.inputLimitMessage(
                    httpStatus,
                    payload,
                );
                if (inputLimit !== null)
                    throw new SystemOneInputLimitError(inputLimit, usage);
                throw new SystemOneProviderError(
                    `${providerName} request failed (HTTP ${httpStatus}).`,
                    usage,
                );
            }
            const accepted = exchange.accept(payload);
            record(attempt, "succeeded", httpStatus, accepted.usage);
            return { value: accepted.value, usage };
        } catch (error) {
            if (error instanceof SystemOneProviderError) throw error;
            const status = statusOf(error, httpStatus);
            record(
                attempt,
                status === 0 ? "unknown" : "failed",
                status,
                reportedUsage,
            );
            if (retries(status, attempt)) {
                await waitAfter(headers, attempt);
                continue;
            }
            throw new SystemOneProviderError(
                status === 0
                    ? `${providerName} request failed or timed out.`
                    : `${providerName} response was invalid (HTTP ${status}).`,
                usage,
            );
        }
    }
    throw new SystemOneProviderError(
        `${providerName} retry budget was exhausted.`,
        usage,
    );
};
