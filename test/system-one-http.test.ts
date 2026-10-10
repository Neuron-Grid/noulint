import { expect, test } from "bun:test";

import {
    fetchSystemOneResponse,
    systemOneRetryDelayMs,
} from "@/src/review/providers/system-one/http.ts";
import type { Fetch } from "@/src/type/review/request.ts";

test("System One transport aborts a stalled request at its deadline", async () => {
    let requestSignal: AbortSignal | undefined;
    const stalledFetch: Fetch = (_input, init) => {
        requestSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
    };

    await expect(
        fetchSystemOneResponse(
            stalledFetch,
            "https://example.invalid",
            {},
            {
                timeoutMs: 5,
                maxResponseBytes: 16,
            },
        ),
    ).rejects.toMatchObject({ kind: "timeout" });
    expect(requestSignal?.aborted).toBe(true);
});

test("System One transport cancels a response once its decoded-body cap is exceeded", async () => {
    const oversizedFetch: Fetch = async () => new Response("12345");

    await expect(
        fetchSystemOneResponse(
            oversizedFetch,
            "https://example.invalid",
            {},
            {
                timeoutMs: 100,
                maxResponseBytes: 4,
            },
        ),
    ).rejects.toMatchObject({ kind: "response-too-large" });
});

test("System One retry delays respect exponential backoff and the configured ceiling", () => {
    const policy = { initialBackoffMs: 100, maxBackoffMs: 1_000 };

    expect(systemOneRetryDelayMs(new Headers(), 1, policy)).toBe(100);
    expect(
        systemOneRetryDelayMs(new Headers({ "retry-after": "4" }), 1, policy),
    ).toBe(1_000);
    expect(
        systemOneRetryDelayMs(
            new Headers({ "retry-after-ms": "25" }),
            2,
            policy,
        ),
    ).toBe(200);
});
