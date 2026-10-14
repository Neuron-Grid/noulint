import { setTimeout } from "node:timers";

/** Computes a bounded retry delay from provider hints and exponential backoff.
 * @param headers Response headers that may advertise a retry delay.
 * @param attempt One-based attempt number.
 * @param policy Configured backoff bounds.
 */
export const systemOneRetryDelayMs = (
    headers: Headers,
    attempt: number,
    policy: { initialBackoffMs: number; maxBackoffMs: number },
) => {
    const retryAfterMsHeader = headers.get("retry-after-ms");
    const retryAfterSecondsHeader = headers.get("retry-after");
    const retryAfterMs =
        retryAfterMsHeader === null ? Number.NaN : Number(retryAfterMsHeader);
    const retryAfterSeconds =
        retryAfterSecondsHeader === null
            ? Number.NaN
            : Number(retryAfterSecondsHeader);
    const advertised =
        Number.isFinite(retryAfterMs) && retryAfterMs >= 0
            ? retryAfterMs
            : Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
              ? retryAfterSeconds * 1000
              : 0;
    const exponential = policy.initialBackoffMs * 2 ** Math.max(0, attempt - 1);
    return Math.min(policy.maxBackoffMs, Math.max(advertised, exponential));
};

/** Waits for the retry delay using the process timer. */
export const waitForSystemOneRetry = async (delayMs: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, delayMs));
