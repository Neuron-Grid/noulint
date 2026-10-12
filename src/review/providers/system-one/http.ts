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

/** A body read under a byte cap; oversized and failed streams are reported, not thrown. */
export type BoundedRead =
    | { status: "read"; bytes: Uint8Array }
    | { status: "too-large" }
    | { status: "failed" };

/** Reads a stream up to `maxBytes`, cancelling it as soon as the cap is exceeded.
 * @param body Response body stream, or null for an empty body.
 * @param maxBytes Maximum decoded byte count.
 */
export const readBoundedBytes = async (
    body: ReadableStream<Uint8Array> | null,
    maxBytes: number,
): Promise<BoundedRead> => {
    if (body === null) return { status: "read", bytes: new Uint8Array() };
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (
            let next = await reader.read();
            !next.done;
            next = await reader.read()
        ) {
            size += next.value.byteLength;
            if (size > maxBytes) {
                await reader.cancel();
                return { status: "too-large" };
            }
            chunks.push(next.value);
        }
    } catch {
        return { status: "failed" };
    } finally {
        reader.releaseLock();
    }
    return {
        status: "read",
        bytes: new Uint8Array(Buffer.concat(chunks, size)),
    };
};

const readBoundedBody = async (response: Response, maxBytes: number) => {
    const read = await readBoundedBytes(response.body, maxBytes);
    if (read.status === "read") return read.bytes;
    throw new SystemOneHttpError(
        read.status === "too-large" ? "response-too-large" : "transport",
        response.status,
    );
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

/** The process HTTP transport, used when a caller supplies none. */
export const globalFetch: Fetch = (input, init) =>
    globalThis.fetch(input, init);

export const waitForSystemOneRetry = async (delayMs: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, delayMs));

const sendWithSignal = (
    fetch: Fetch,
    url: string,
    init: RequestInit,
    signal: AbortSignal,
) =>
    fetch(url, { ...init, redirect: "error", signal }).catch(() => {
        throw new SystemOneHttpError("transport");
    });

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
    const deadline = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
        controller.abort();
        deadline.reject(new SystemOneHttpError("timeout"));
    }, options.timeoutMs);
    const receive = async () => {
        const response = await sendWithSignal(
            fetch,
            url,
            init,
            controller.signal,
        );
        return {
            status: response.status,
            ok: response.ok,
            headers: response.headers,
            bytes: await readBoundedBody(response, options.maxResponseBytes),
        };
    };
    try {
        return await Promise.race([receive(), deadline.promise]);
    } finally {
        clearTimeout(timer);
    }
};
