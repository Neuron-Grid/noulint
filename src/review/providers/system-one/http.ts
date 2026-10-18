import { clearTimeout, setTimeout } from "node:timers";

import type { Fetch } from "@/src/type/review/request.ts";

export {
    systemOneRetryDelayMs,
    waitForSystemOneRetry,
} from "@/src/review/providers/system-one/retry.ts";

export class SystemOneHttpError extends Error {
    readonly kind: "timeout" | "transport" | "response-too-large";
    readonly status: number;
    readonly connectionFailure: boolean;

    constructor(
        kind: SystemOneHttpError["kind"],
        status = 0,
        connectionFailure = false,
    ) {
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
        this.connectionFailure = connectionFailure;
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

/** Captures the current process HTTP transport for a provider instance. */
export const captureGlobalFetch = (): Fetch =>
    globalThis.fetch.bind(globalThis);

/** Forwards each invocation to the current process HTTP transport. */
export const globalFetch: Fetch = (input, init) =>
    globalThis.fetch(input, init);

const sendWithSignal = async (
    fetch: Fetch,
    url: string,
    init: RequestInit,
    signal: AbortSignal,
) => {
    try {
        return await fetch(url, { ...init, redirect: "error", signal });
    } catch (error) {
        throw new SystemOneHttpError(
            "transport",
            0,
            isConnectionFailure(error),
        );
    }
};

const isConnectionFailure = (error: unknown) =>
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    [
        "ConnectionRefused",
        "ENOTFOUND",
        "EAI_AGAIN",
        "ENETUNREACH",
        "EHOSTUNREACH",
        "ECONNREFUSED",
    ].includes(error.code);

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
