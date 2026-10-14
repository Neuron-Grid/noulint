import { expect, test } from "bun:test";

import type { SystemOneEvaluationContext } from "@/src/type/review/system-one.ts";
import {
    captureFetch,
    contextFor,
    providerCases,
    request,
    successResponse,
} from "@/test/system-one-test-helpers.ts";

for (const providerCase of providerCases) {
    test(`${providerCase.name} retries only bounded 429/529 responses and retains every attempt`, async () => {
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

    test(`${providerCase.name} preserves reported usage when the retry budget is exhausted`, async () => {
        const errorBody =
            providerCase.providerId === "typesafe"
                ? JSON.stringify({
                      usage: { input_tokens: 3, output_tokens: 1 },
                  })
                : JSON.stringify({
                      result: { usage: { input_tokens: 3, output_tokens: 1 } },
                  });
        const transport = captureFetch(
            () => new Response(errorBody, { status: 429 }),
        );
        const provider = providerCase.createProvider(transport.fetch);

        await expect(
            provider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: [
                {
                    attempt: 1,
                    retry: false,
                    httpStatus: 429,
                    usage: { unit: "tokens", input: 3, output: 1 },
                },
                {
                    attempt: 2,
                    retry: true,
                    httpStatus: 429,
                    usage: { unit: "tokens", input: 3, output: 1 },
                },
                {
                    attempt: 3,
                    retry: true,
                    httpStatus: 429,
                    usage: { unit: "tokens", input: 3, output: 1 },
                },
            ],
        });
        expect(transport.requests).toHaveLength(3);
    });

    test(`${providerCase.name} preserves usage on HTTP, UTF-8 and transport failures`, async () => {
        const httpTransport = captureFetch(
            () => new Response("{}", { status: 413 }),
        );
        const httpProvider = providerCase.createProvider(httpTransport.fetch);
        await expect(
            httpProvider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: [
                {
                    phase: "evaluation",
                    attempt: 1,
                    retry: false,
                    httpStatus: 413,
                    outcome: "failed",
                },
            ],
        });
        expect(httpTransport.requests).toHaveLength(1);

        const utf8Transport = captureFetch(
            () => new Response(new Uint8Array([0xff])),
        );
        const utf8Provider = providerCase.createProvider(utf8Transport.fetch);
        await expect(
            utf8Provider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: [
                {
                    phase: "evaluation",
                    httpStatus: 200,
                    outcome: "failed",
                    usage: { unit: "unknown" },
                },
            ],
        });

        const networkTransport = captureFetch(async () => {
            throw new TypeError("synthetic transport failure");
        });
        const networkProvider = providerCase.createProvider(
            networkTransport.fetch,
        );
        await expect(
            networkProvider.evaluate(request, contextFor(providerCase)),
        ).rejects.toMatchObject({
            usage: [
                {
                    phase: "evaluation",
                    attempt: 1,
                    retry: false,
                    httpStatus: 0,
                    outcome: "unknown",
                },
            ],
        });
    });
}

for (const providerCase of providerCases) {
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
