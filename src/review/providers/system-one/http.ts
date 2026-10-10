import type { Fetch } from "@/src/type/review/request.ts";

export class SystemOneHttpError extends Error {
    readonly kind: "timeout" | "transport" | "response-too-large";
    readonly status: number;

    constructor(kind: SystemOneHttpError["kind"], status = 0) {
        super(
            kind === "timeout"
                ? "System One request timed out."
                : kind === "response-too-large"
                  ? "System One response exceeded the configured byte limit."
                  : "System One transport failed.",
        );
        this.name = "SystemOneHttpError";
        this.kind = kind;
        this.status = status;
    }
}

const readBoundedBody = async (response: Response, maxBytes: number) => {
    if (response.body === null) return new Uint8Array();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
                await reader.cancel();
                throw new SystemOneHttpError(
                    "response-too-large",
                    response.status,
                );
            }
            chunks.push(value);
        }
    } catch (error) {
        if (error instanceof SystemOneHttpError) throw error;
        throw new SystemOneHttpError("transport", response.status);
    } finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
};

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

export const waitForSystemOneRetry = async (delayMs: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, delayMs));

/** Reads a complete HTTP response under one deadline and a decoded-body byte cap.
 * @param fetch HTTP transport.
 * @param url Fixed provider endpoint.
 * @param init Request method, headers, and body.
 * @param options Timeout and maximum decoded response size.
 */
export const fetchSystemOneResponse = async (
    fetch: Fetch,
    url: string,
    init: RequestInit,
    options: { timeoutMs: number; maxResponseBytes: number },
) => {
    const controller = new AbortController();
    let rejectDeadline: (reason: SystemOneHttpError) => void = () => {};
    const deadline = new Promise<never>((_resolve, reject) => {
        rejectDeadline = reject;
    });
    const timer = setTimeout(() => {
        controller.abort();
        rejectDeadline(new SystemOneHttpError("timeout"));
    }, options.timeoutMs);
    const receive = async () => {
        let response: Response;
        try {
            response = await fetch(url, {
                ...init,
                redirect: "error",
                signal: controller.signal,
            });
        } catch {
            throw new SystemOneHttpError("transport");
        }
        const bytes = await readBoundedBody(response, options.maxResponseBytes);
        return {
            status: response.status,
            ok: response.ok,
            headers: response.headers,
            bytes,
        };
    };
    try {
        return await Promise.race([receive(), deadline]);
    } finally {
        clearTimeout(timer);
    }
};
