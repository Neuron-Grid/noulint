import type { Fetch } from "@/src/adapters/providers/options.ts";

export type TransportCall = { url: string; init: RequestInit | undefined };

/**
 * A fixture transport that answers each call from its zero-based index, URL,
 * and init, and records every call so a test reads request counts from the log.
 */
export const scriptedTransport = (
    respond: (
        call: TransportCall & { index: number },
        calls: readonly TransportCall[],
    ) => Response | Promise<Response>,
) => {
    const calls: TransportCall[] = [];
    const fetch: Fetch = async (url, init) => {
        calls.push({ url, init });
        return respond({ index: calls.length - 1, url, init }, calls);
    };
    return { fetch, calls };
};

/** The rejection of an operation, or undefined when it resolves. */
export const failureOf = (operation: Promise<unknown>) =>
    operation.then(
        () => undefined,
        (error: unknown) => error,
    );
