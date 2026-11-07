import { expect, test } from "bun:test";

import {
    createSystemOneAdapter,
    type SystemOneWireProtocol,
} from "@/src/adapters/providers/system-one/adapter.ts";
import { resolveSystemOneBinding } from "@/src/adapters/providers/system-one/catalog.ts";
import {
    normalizeSystemOneResponse,
    reportedUsageFrom,
} from "@/src/adapters/providers/system-one/core.ts";
import type { SystemOneEvaluationContext } from "@/src/audit/system-one/model.ts";
import {
    answers,
    captureFetch,
    contextFor,
    providerCases,
    request,
    successResponse,
} from "@/test/system-one-test-helpers.ts";

const binding = resolveSystemOneBinding("clef", { providerId: "cloudflare" });
const protocol: SystemOneWireProtocol = {
    providerId: "cloudflare",
    providerName: "Fixture",
    url: "https://system-one.invalid/evaluate",
    bearerToken: "fixture-token",
    normalize: normalizeSystemOneResponse,
    usageFrom: reportedUsageFrom,
    inputLimitMessage: () => null,
};
const fixtureContext: SystemOneEvaluationContext = {
    evaluationId: "system-one-transport-test",
    modelId: "clef",
    experimentalOptIn: true,
};

const validPayload = () => ({
    model: "clef",
    answers: Object.fromEntries(
        Object.values(answers).map((answer, index) => [`q${index}`, answer]),
    ),
    usage: { input_tokens: 17, output_tokens: 5 },
});

const createFixtureProvider = (
    fetch: (input: string, init?: RequestInit) => Promise<Response>,
    overrides: { timeoutMs?: number } = {},
    wait: (delayMs: number) => Promise<void> = async () => {},
) => {
    const testBinding = structuredClone(binding);
    testBinding.capabilities.timeoutMs = overrides.timeoutMs ?? 30_000;
    return createSystemOneAdapter({
        binding: testBinding,
        protocol,
        fetch,
        wait,
    });
};

const response = (
    status: number,
    payload: unknown,
    headers: Headers = new Headers(),
) => new Response(JSON.stringify(payload), { status, headers });

const errorWithCode = (code: string) =>
    Object.assign(new Error("transport"), { code });

test("HTTP status failures retry up to four attempts and replay the same body", async () => {
    for (const status of [413, 402, 429, 529, 500, 400, 201]) {
        const transport = captureFetch(() => response(status, validPayload()));
        const provider = createFixtureProvider(transport.fetch);

        await expect(
            provider.evaluate(request, fixtureContext),
        ).rejects.toMatchObject({
            usage: Array.from({ length: 4 }, (_, index) => ({
                attempt: index + 1,
                retry: index > 0,
                outcome: "failed",
                httpStatus: status,
            })),
        });
        expect(transport.requests).toHaveLength(4);
        const requestBody = transport.requests[0]?.init?.body;
        expect(requestBody).toBeDefined();
        expect(
            transport.requests.every(({ init }) => init?.body === requestBody),
        ).toBe(true);
    }
});

test("a malformed HTTP 200 retries four times and retains usage from every response", async () => {
    const transport = captureFetch(() =>
        response(200, {
            ...validPayload(),
            answers: {},
        }),
    );
    const provider = createFixtureProvider(transport.fetch);

    await expect(
        provider.evaluate(request, fixtureContext),
    ).rejects.toMatchObject({
        usage: Array.from({ length: 4 }, (_, index) => ({
            attempt: index + 1,
            retry: index > 0,
            outcome: "failed",
            httpStatus: 200,
            usage: { unit: "tokens", input: 17, output: 5 },
        })),
    });
    expect(transport.requests).toHaveLength(4);
});

test("invalid UTF-8 HTTP 200 responses retain four unknown-usage attempts", async () => {
    const transport = captureFetch(() => new Response(new Uint8Array([0xff])));
    const provider = createFixtureProvider(transport.fetch);

    await expect(
        provider.evaluate(request, fixtureContext),
    ).rejects.toMatchObject({
        usage: [1, 2, 3, 4].map((attempt) => ({
            attempt,
            retry: attempt > 1,
            outcome: "failed",
            httpStatus: 200,
            usage: { unit: "unknown" },
        })),
    });
    expect(transport.requests).toHaveLength(4);
});

test("timeouts retry up to four times", async () => {
    let attempts = 0;
    const provider = createFixtureProvider(
        async () => {
            attempts += 1;
            return new Promise<Response>(() => {});
        },
        { timeoutMs: 1 },
    );

    await expect(
        provider.evaluate(request, fixtureContext),
    ).rejects.toMatchObject({
        usage: Array.from({ length: 4 }, (_, index) => ({
            attempt: index + 1,
            retry: index > 0,
            outcome: "unknown",
            httpStatus: 0,
        })),
    });
    expect(attempts).toBe(4);
});

test("a provider-level invalid result uses the same four-attempt budget", async () => {
    const transport = captureFetch(() =>
        response(200, validPayload(), new Headers({ "retry-after": "4" })),
    );
    const delays: number[] = [];
    const provider = createFixtureProvider(
        transport.fetch,
        {},
        async (delay) => {
            delays.push(delay);
        },
    );

    await expect(
        provider.evaluate(request, fixtureContext, () => {
            throw new Error("audit validation rejected this result");
        }),
    ).rejects.toMatchObject({
        usage: Array.from({ length: 4 }, (_, index) => ({
            attempt: index + 1,
            retry: index > 0,
            outcome: "failed",
            httpStatus: 200,
            usage: { unit: "tokens", input: 17, output: 5 },
        })),
    });
    expect(transport.requests).toHaveLength(4);
    expect(delays).toEqual([1_000, 1_000, 1_000]);
});

test("mixed HTTP and malformed-200 failures share four attempts, then stop", async () => {
    const transport = captureFetch((index) => {
        if (index === 0) return response(402, validPayload());
        if (index === 1)
            return response(200, { ...validPayload(), answers: {} });
        if (index === 2) return response(503, validPayload());
        return response(200, { ...validPayload(), answers: {} });
    });
    const provider = createFixtureProvider(transport.fetch);

    await expect(
        provider.evaluate(request, fixtureContext),
    ).rejects.toMatchObject({
        usage: [
            { attempt: 1, retry: false, httpStatus: 402, outcome: "failed" },
            {
                attempt: 2,
                retry: true,
                httpStatus: 200,
                outcome: "failed",
                usage: { unit: "tokens", input: 17, output: 5 },
            },
            { attempt: 3, retry: true, httpStatus: 503, outcome: "failed" },
            {
                attempt: 4,
                retry: true,
                httpStatus: 200,
                outcome: "failed",
                usage: { unit: "tokens", input: 17, output: 5 },
            },
        ],
    });
    expect(transport.requests).toHaveLength(4);
    const requestBody = transport.requests[0]?.init?.body;
    expect(
        transport.requests.every(({ init }) => init?.body === requestBody),
    ).toBe(true);
});

test("a later valid response succeeds after an invalid result", async () => {
    const transport = captureFetch((index) =>
        index === 0
            ? response(200, { ...validPayload(), answers: {} })
            : response(200, validPayload()),
    );
    const provider = createFixtureProvider(transport.fetch);

    const result = await provider.evaluate(request, fixtureContext);

    expect(transport.requests).toHaveLength(2);
    expect(result.usage).toEqual([
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "failed",
            httpStatus: 200,
            usage: { unit: "tokens", input: 17, output: 5 },
        },
        {
            phase: "evaluation",
            attempt: 2,
            retry: true,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: 17, output: 5 },
        },
    ]);
});

test("Bun connection-stage failures do not retry", async () => {
    for (const code of [
        "ENOTFOUND",
        "EAI_AGAIN",
        "ENETUNREACH",
        "EHOSTUNREACH",
        "ECONNREFUSED",
        "ConnectionRefused",
    ]) {
        let attempts = 0;
        const provider = createFixtureProvider(async () => {
            attempts += 1;
            throw errorWithCode(code);
        });

        await expect(
            provider.evaluate(request, fixtureContext),
        ).rejects.toMatchObject({
            usage: [
                { attempt: 1, retry: false, outcome: "unknown", httpStatus: 0 },
            ],
        });
        expect(attempts).toBe(1);
    }
});

test("unknown transport exceptions retry four times", async () => {
    let attempts = 0;
    const provider = createFixtureProvider(async () => {
        attempts += 1;
        throw new TypeError("synthetic transport failure");
    });

    await expect(
        provider.evaluate(request, fixtureContext),
    ).rejects.toMatchObject({
        usage: Array.from({ length: 4 }, (_, index) => ({
            attempt: index + 1,
            retry: index > 0,
            outcome: "unknown",
            httpStatus: 0,
        })),
    });
    expect(attempts).toBe(4);
});

for (const providerCase of providerCases) {
    test(`${providerCase.name} retries 429/529 before accepting a valid response`, async () => {
        const transport = captureFetch((index) => {
            if (index === 0) return new Response("not-json", { status: 429 });
            if (index === 1)
                return new Response(new Uint8Array([0xff]), { status: 529 });
            return successResponse(providerCase);
        });
        const provider = providerCase.createProvider(transport.fetch);

        const result = await provider.evaluate(
            request,
            contextFor(providerCase),
        );

        expect(transport.requests).toHaveLength(3);
        expect(result.usage).toEqual([
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "failed",
                httpStatus: 429,
                usage: { unit: "unknown" },
            },
            {
                phase: "evaluation",
                attempt: 2,
                retry: true,
                outcome: "failed",
                httpStatus: 529,
                usage: { unit: "unknown" },
            },
            {
                phase: "evaluation",
                attempt: 3,
                retry: true,
                outcome: "succeeded",
                httpStatus: 200,
                usage: { unit: "tokens", input: 17, output: 5 },
            },
        ]);
    });

    test(`${providerCase.name} retains all four reported usages after exhaustion`, async () => {
        const errorBody =
            providerCase.providerId !== "cloudflare"
                ? JSON.stringify({
                      usage: { input_tokens: 3, output_tokens: 1 },
                  })
                : JSON.stringify({
                      success: false,
                      errors: [],
                      messages: [],
                      result: { usage: { input_tokens: 3, output_tokens: 1 } },
                  });
        const transport = captureFetch(
            () => new Response(errorBody, { status: 429 }),
        );
        const provider = providerCase.createProvider(transport.fetch);

        await expect(
            provider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: Array.from({ length: 4 }, (_, index) => ({
                attempt: index + 1,
                retry: index > 0,
                httpStatus: 429,
                usage: { unit: "tokens", input: 3, output: 1 },
            })),
        });
        expect(transport.requests).toHaveLength(4);
    });

    test(`${providerCase.name} makes only one conformance attempt`, async () => {
        const transport = captureFetch(
            () => new Response("not-json", { status: 429 }),
        );
        const provider = providerCase.createProvider(transport.fetch);
        const context: SystemOneEvaluationContext = {
            ...contextFor(providerCase),
            usagePhase: "conformance",
        };

        await expect(provider.evaluate(request, context)).rejects.toMatchObject(
            {
                usage: [
                    {
                        phase: "conformance",
                        attempt: 1,
                        retry: false,
                        outcome: "failed",
                        httpStatus: 429,
                    },
                ],
            },
        );
        expect(transport.requests).toHaveLength(1);
    });
}

test("conformance attempts are distinguished from review evaluation usage", async () => {
    const providerCase = providerCases.find(
        ({ providerId }) => providerId === "cloudflare",
    );
    if (providerCase === undefined)
        throw new Error("Missing Cloudflare provider fixture.");
    const transport = captureFetch(() => successResponse(providerCase));
    const provider = providerCase.createProvider(transport.fetch);
    const context: SystemOneEvaluationContext = {
        ...contextFor(providerCase),
        usagePhase: "conformance",
    };

    const result = await provider.evaluate(request, context);

    expect(result.usage[0]?.phase).toBe("conformance");
});
