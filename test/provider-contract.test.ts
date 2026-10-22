import { expect, test } from "bun:test";
import { resolveSystemOneBinding } from "@/src/adapters/providers/system-one/catalog.ts";
import { SystemOneProviderError } from "@/src/audit/system-one/errors.ts";
import type { SystemOneProviderModelBinding } from "@/src/audit/system-one/model.ts";
import {
    answers,
    captureFetch,
    contextFor,
    providerCases,
    request,
    successResponse,
    wrapResponse,
} from "@/test/system-one-test-helpers.ts";

for (const providerCase of providerCases) {
    test(`${providerCase.name} adapter preserves the canonical provider contract`, async () => {
        const transport = captureFetch(() => successResponse(providerCase));
        const provider = providerCase.createProvider(transport.fetch);

        const result = await provider.evaluate(
            request,
            contextFor(providerCase),
        );
        const sentBody = JSON.parse(String(transport.requests[0]?.init?.body));

        expect(result.providerId).toBe(providerCase.providerId);
        expect(result.modelId).toBe(providerCase.modelId);
        expect(result.requestedModel).toBe(providerCase.requestedModel);
        expect(result.reportedModel).toBe(providerCase.reportedModel);
        expect(result.questionIds).toEqual(Object.keys(request.questions));
        expect(result.answers).toEqual(answers);
        expect(Object.keys(sentBody.questions)).toEqual(
            providerCase.providerId === "typesafe"
                ? Object.keys(request.questions)
                : ["q0", "q1", "q2"],
        );
        expect(result.usage).toEqual([
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "succeeded",
                httpStatus: 200,
                usage: { unit: "tokens", input: 17, output: 5 },
            },
        ]);
    });

    test(`${providerCase.name} adapter rejects missing answers and retains response usage`, async () => {
        const binding = resolveSystemOneBinding(providerCase.modelId, {
            providerId: providerCase.providerId,
        });
        const oneAttemptBinding: SystemOneProviderModelBinding = {
            ...binding,
            capabilities: {
                ...binding.capabilities,
                retry: { ...binding.capabilities.retry, maxAttempts: 1 },
            },
        };
        const incomplete = JSON.stringify({
            model: providerCase.reportedModel,
            answers: {},
            usage: { input_tokens: 17, output_tokens: 5 },
        });
        const body = wrapResponse(providerCase, incomplete);
        const transport = captureFetch(() => new Response(body));
        const provider = providerCase.createBoundProvider(
            oneAttemptBinding,
            transport.fetch,
        );
        const failure = await provider
            .evaluate(request, contextFor(providerCase))
            .then(
                () => undefined,
                (error: unknown) => error,
            );

        expect(failure).toBeInstanceOf(SystemOneProviderError);
        if (!(failure instanceof SystemOneProviderError))
            throw new Error(
                "Missing answers did not fail the provider contract.",
            );
        expect(failure.usage).toEqual([
            {
                phase: "evaluation",
                attempt: 1,
                retry: false,
                outcome: "failed",
                httpStatus: 200,
                usage: { unit: "tokens", input: 17, output: 5 },
            },
        ]);
        expect(transport.requests).toHaveLength(1);
    });
}
