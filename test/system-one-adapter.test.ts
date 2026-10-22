import { expect, test } from "bun:test";
import {
    createSystemOneAdapter,
    type SystemOneWireProtocol,
} from "@/src/adapters/providers/system-one/adapter.ts";
import { resolveSystemOneBinding } from "@/src/adapters/providers/system-one/catalog.ts";
import {
    normalizeSystemOneResponse,
    reportedUsageFrom,
    SystemOneProviderError,
    SystemOneReadinessError,
} from "@/src/adapters/providers/system-one/core.ts";
import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import type {
    SystemOneEvaluationContext,
    SystemOneProviderModelBinding,
    SystemOneUsageAttempt,
} from "@/src/audit/system-one/model.ts";
import {
    answers,
    captureFetch,
    request,
} from "@/test/system-one-test-helpers.ts";

const clefBinding = resolveSystemOneBinding("clef", {
    providerId: "cloudflare",
});

/** A minimal third wire protocol: plain JSON responses on a fixture endpoint. */
const fixtureProtocol = (
    overrides: Partial<SystemOneWireProtocol> = {},
): SystemOneWireProtocol => ({
    providerId: "cloudflare",
    providerName: "Fixture",
    url: "https://system-one.invalid/evaluate",
    bearerToken: "fixture-token",
    normalize: normalizeSystemOneResponse,
    usageFrom: reportedUsageFrom,
    inputLimitMessage: () => null,
    ...overrides,
});

const context = (experimentalOptIn: boolean): SystemOneEvaluationContext => ({
    evaluationId: "adapter-test",
    modelId: "clef",
    experimentalOptIn,
});

const wireAnswers = Object.fromEntries(
    Object.values(answers).map((answer, index) => [`q${index}`, answer]),
);

const plainResponse = (body: Record<string, unknown>) =>
    new Response(
        JSON.stringify({
            model: "clef",
            answers: wireAnswers,
            usage: { input_tokens: 9, output_tokens: 2 },
            ...body,
        }),
    );

test("a new wire protocol reuses the shared wire IDs, canonical answers, and attempt ledger", async () => {
    const transport = captureFetch(() => plainResponse({}));
    const provider = createSystemOneAdapter({
        binding: clefBinding,
        protocol: fixtureProtocol(),
        fetch: transport.fetch,
    });

    const result = await provider.evaluate(request, context(true));

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.url).toBe(
        "https://system-one.invalid/evaluate",
    );
    const body = JSON.parse(String(transport.requests[0]?.init?.body));
    expect(Object.keys(body.questions)).toEqual(["q0", "q1", "q2"]);
    expect(body.model).toBe("clef");
    expect(result.questionIds).toEqual(Object.keys(request.questions));
    expect(result.answers).toEqual(answers);
    expect(result.usage).toEqual([
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: 9, output: 2 },
        },
    ]);
});

test("capability readiness gates every protocol before HTTP", async () => {
    const transport = captureFetch(() => plainResponse({}));
    const provider = createSystemOneAdapter({
        binding: clefBinding,
        protocol: fixtureProtocol(),
        fetch: transport.fetch,
    });

    await expect(provider.evaluate(request, context(false))).rejects.toThrow(
        new SystemOneReadinessError(
            "Fixture System One evaluation requires explicit experimental opt-in.",
        ),
    );
    expect(transport.requests).toHaveLength(0);
});

test("adapter configuration is fixed before caller-owned options can change", async () => {
    const binding: SystemOneProviderModelBinding = structuredClone(clefBinding);
    const protocol = fixtureProtocol();
    const transport = captureFetch(() => plainResponse({}));
    const replacement = captureFetch(() => plainResponse({}));
    const options = { binding, protocol, fetch: transport.fetch };
    const provider = createSystemOneAdapter(options);

    binding.capabilities.maxQuestions = 0;
    expect(Reflect.set(binding, "responseModel", "changed-model")).toBe(true);
    protocol.providerId = "typesafe";
    protocol.url = "https://changed.invalid/evaluate";
    protocol.bearerToken = "changed-fixture-token";
    options.fetch = replacement.fetch;

    const result = await provider.evaluate(request, context(true));

    expect(result.providerId).toBe("cloudflare");
    expect(result.reportedModel).toBe("clef");
    expect(transport.requests).toHaveLength(1);
    expect(replacement.requests).toHaveLength(0);
    expect(transport.requests[0]?.url).toBe(
        "https://system-one.invalid/evaluate",
    );
    expect(
        new Headers(transport.requests[0]?.init?.headers).get("authorization"),
    ).toBe("Bearer fixture-token");
    expect((await provider.getCapabilities("clef")).maxQuestions).toBe(64);
    expect(Object.isFrozen(binding)).toBe(false);
    expect(Object.isFrozen(protocol)).toBe(false);
});

test("an incomplete wire answer mapping fails closed with the attempt ledger", async () => {
    const transport = captureFetch(() => plainResponse({}));
    const binding: SystemOneProviderModelBinding = {
        ...clefBinding,
        capabilities: {
            ...clefBinding.capabilities,
            retry: {
                ...clefBinding.capabilities.retry,
                initialBackoffMs: 0,
                maxBackoffMs: 0,
            },
        },
    };
    const provider = createSystemOneAdapter({
        binding,
        protocol: fixtureProtocol({
            normalize: (payload, wireRequest, model) => {
                const normalized = normalizeSystemOneResponse(
                    payload,
                    wireRequest,
                    model,
                );
                const { q1: _omitted, ...partial } = normalized.answers;
                return { ...normalized, answers: partial };
            },
        }),
        fetch: transport.fetch,
    });

    const failure = await provider.evaluate(request, context(true)).then(
        () => undefined,
        (error: unknown) => error,
    );

    if (!(failure instanceof SystemOneProviderError))
        throw new Error("Incomplete answer mapping did not fail as expected.");
    expect(failure.message).toBe("Fixture response was invalid (HTTP 200).");
    expect(failure.usage).toEqual(
        Array.from({ length: 4 }, (_, index) => ({
            phase: "evaluation",
            attempt: index + 1,
            retry: index > 0,
            outcome: "failed",
            httpStatus: 200,
            usage: { unit: "tokens", input: 9, output: 2 },
        })),
    );
});

test("System One errors retain an immutable copy of their usage attempts", () => {
    const usage: SystemOneUsageAttempt[] = [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "failed",
            httpStatus: 413,
            usage: { unit: "tokens", input: 3, output: 1 },
        },
    ];
    const error = new SystemOneProviderError("failed", usage);

    const firstUsage = usage[0]?.usage;
    if (firstUsage !== undefined && "input" in firstUsage)
        firstUsage.input = 99;
    usage.push({
        phase: "evaluation",
        attempt: 2,
        retry: true,
        outcome: "failed",
        httpStatus: 503,
        usage: { unit: "unknown" },
    });

    expect(error).toBeInstanceOf(SystemOneProviderError);
    expect(error.name).toBe("SystemOneProviderError");
    expect(error.usage).toEqual([
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "failed",
            httpStatus: 413,
            usage: { unit: "tokens", input: 3, output: 1 },
        },
    ]);
    expect(Object.isFrozen(error.usage)).toBe(true);
    expect(Object.isFrozen(error.usage[0])).toBe(true);
    expect(Object.isFrozen(error.usage[0]?.usage)).toBe(true);
    expect(Object.isFrozen(usage)).toBe(false);
    expect(Object.isFrozen(usage[0]?.usage)).toBe(false);
    expect(Object.isFrozen(error)).toBe(false);
    expect(Reflect.set(error, "usage", [])).toBe(false);
    expect(Reflect.defineProperty(error, "usage", { value: [] })).toBe(false);
});

test("the admission budget measures exactly the body that is sent", async () => {
    const transport = captureFetch(() => plainResponse({}));
    const provider = createSystemOneAdapter({
        binding: clefBinding,
        protocol: fixtureProtocol(),
        fetch: transport.fetch,
    });

    await provider.evaluate(request, context(true));

    const sent = String(transport.requests[0]?.init?.body);
    expect(
        assessSystemOneRequestBudget(request, clefBinding).requestBytes,
    ).toBe(new TextEncoder().encode(sent).byteLength);
});
