import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { fetchSystemOneResponse } from "@/src/adapters/providers/system-one/http.ts";
import { systemOneRetryDelayMs } from "@/src/adapters/providers/system-one/retry.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");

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
    expect(
        systemOneRetryDelayMs(
            new Headers({ "retry-after": "0.8", "retry-after-ms": "25" }),
            1,
            policy,
        ),
    ).toBe(800);
});

test("System One deadlines and retry waits ignore ambient timer replacement", () => {
    const script = `
import assert from "node:assert/strict";
const { fetchSystemOneResponse, waitForSystemOneRetry } = await import(${JSON.stringify(join(PROJECT_ROOT, "src", "adapters", "providers", "system-one", "http.ts"))});
let replacementSetTimeoutCalls = 0;
let replacementClearTimeoutCalls = 0;
let requestSignal;
globalThis.setTimeout = (callback) => {
    replacementSetTimeoutCalls += 1;
    callback();
    return 1;
};
globalThis.clearTimeout = () => {
    replacementClearTimeoutCalls += 1;
};
const stalledFetch = (_input, init) => {
    requestSignal = init?.signal ?? undefined;
    return new Promise(() => {});
};
const pendingResponse = fetchSystemOneResponse(stalledFetch, "https://example.invalid", {}, { timeoutMs: 20, maxResponseBytes: 16 });
assert.equal(replacementSetTimeoutCalls, 0);
assert.equal(requestSignal?.aborted, false);
await assert.rejects(pendingResponse, (error) => error.kind === "timeout");
assert.equal(requestSignal?.aborted, true);
let retryWaitResolved = false;
const retryWait = waitForSystemOneRetry(20).then(() => { retryWaitResolved = true; });
assert.equal(retryWaitResolved, false);
await retryWait;
assert.equal(replacementSetTimeoutCalls, 0);
assert.equal(replacementClearTimeoutCalls, 0);
`;
    const result = spawnSync(
        process.execPath,
        ["--no-env-file", "-e", script],
        {
            cwd: PROJECT_ROOT,
            encoding: "utf8",
            env: {},
            timeout: 5_000,
        },
    );

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
});
