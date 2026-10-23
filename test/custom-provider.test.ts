import { expect, test } from "bun:test";
import {
    createCustomSystemOneBinding,
    createCustomSystemOneProvider,
} from "@/src/adapters/providers/custom.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import type { SystemOneModelId } from "@/src/audit/system-one/model.ts";
import type { CustomProviderConfiguration } from "@/src/config/user-config.ts";
import {
    answers,
    captureFetch,
    request,
} from "@/test/system-one-test-helpers.ts";

const definition = (
    overrides: Partial<CustomProviderConfiguration> = {},
): CustomProviderConfiguration => ({
    base_url: "https://example.invalid",
    model: "vendor-model-v1",
    response_model: { match: "exact", model: "vendor-model-v1" },
    http_headers: { "x-client": "noulint-test" },
    env_http_headers: {},
    readiness: { eligibility: "baseline" },
    context_window_tokens: 64_000,
    context_safety_margin_tokens: 16_000,
    max_input_bytes: 48_000,
    max_state_plus_longest_question_tokens: 32_000,
    state_question_safety_margin_tokens: 8_000,
    max_body_bytes: 1_048_576,
    max_response_bytes: 1_048_576,
    max_questions: null,
    timeout_ms: 30_000,
    ...overrides,
});

const answerWire = JSON.stringify(answers);
const response = (model: string, answersJson = answerWire) =>
    new Response(
        `{"model":${JSON.stringify(model)},"answers":${answersJson},"usage":{"input_tokens":17,"output_tokens":5}}`,
        { headers: { "content-type": "application/json" } },
    );

const contextFor = (modelId: SystemOneModelId) => ({
    evaluationId: "custom-provider-test",
    modelId,
});

const create = (fetch: Fetch, config = definition()) => {
    const binding = createCustomSystemOneBinding({
        id: "team-api",
        model: "review-model",
        definition: config,
    });
    const provider = createCustomSystemOneProvider({
        binding,
        baseUrl: config.base_url,
        headers: config.http_headers,
        fetch,
    });
    return { binding, provider };
};

const createWithHeaders = (
    fetch: Fetch,
    headers: Readonly<Record<string, string>>,
    config = definition(),
) => {
    const binding = createCustomSystemOneBinding({
        id: "team-api",
        model: "review-model",
        definition: config,
    });
    return createCustomSystemOneProvider({
        binding,
        baseUrl: config.base_url,
        headers,
        fetch,
    });
};

test("custom provider uses standard System One, all answer types, headers, and no implicit auth", async () => {
    const transport = captureFetch(() => response("vendor-model-v1"));
    const { binding, provider } = create(transport.fetch);

    const result = await provider.evaluate(
        request,
        contextFor(binding.modelId),
    );

    expect(transport.requests).toHaveLength(1);
    const sent = transport.requests[0];
    expect(sent?.url).toBe("https://example.invalid/v1/systemone");
    const headers = new Headers(sent?.init?.headers);
    expect(headers.get("x-client")).toBe("noulint-test");
    expect(headers.has("authorization")).toBe(false);
    expect(JSON.parse(String(sent?.init?.body)).model).toBe("vendor-model-v1");
    expect(result.providerId).toBe("custom-provider:team-api");
    expect(result.modelId).toBe("custom-model:review-model");
    expect(result.answers).toEqual(answers);
});

test("custom response model prefix accepts versioned names", async () => {
    const config = definition({
        response_model: { match: "prefix", prefix: "vendor-model-" },
    });
    const transport = captureFetch(() => response("vendor-model-2026-10"));
    const { binding, provider } = create(transport.fetch, config);

    const result = await provider.evaluate(
        request,
        contextFor(binding.modelId),
    );

    expect(result.reportedModel).toBe("vendor-model-2026-10");
});

test("custom provider rejects managed, invalid, undeclared, and missing headers", () => {
    const fetch: Fetch = async () => response("vendor-model-v1");
    for (const headers of [
        { Authorization: "Bearer injected" },
        { "x-client": "bad\r\nheader" },
        { "x-unlisted": "value" },
        {},
    ]) {
        expect(() => createWithHeaders(fetch, headers)).toThrow();
    }
    const configured = definition({ env_key: "TEAM_API_KEY" });
    const binding = createCustomSystemOneBinding({
        id: "team-api",
        model: "review-model",
        definition: configured,
    });
    expect(() =>
        createCustomSystemOneProvider({
            binding,
            baseUrl: configured.base_url,
            bearerToken: "bad\r\ncredential",
            headers: configured.http_headers,
            fetch,
        }),
    ).toThrow();
});

test("custom provider snapshots caller headers at construction", async () => {
    const sent: RequestInit[] = [];
    const fetch: Fetch = async (_url, init) => {
        if (init !== undefined) sent.push(init);
        return response("vendor-model-v1");
    };
    const headers: Record<string, string> = { "x-client": "before" };
    const provider = createWithHeaders(fetch, headers);
    headers["x-client"] = "after";
    headers["authorization"] = "Bearer injected";

    await provider.evaluate(request, contextFor("custom-model:review-model"));

    const sentHeaders = new Headers(sent[0]?.headers);
    expect(sentHeaders.get("x-client")).toBe("before");
    expect(sentHeaders.has("authorization")).toBe(false);
});

test("custom provider does not unwrap Cloudflare envelopes or adjust Clef scores", async () => {
    const envelopeTransport = captureFetch(
        () =>
            new Response(
                JSON.stringify({
                    result: {
                        model: "vendor-model-v1",
                        answers: answers,
                        usage: { input_tokens: 17, output_tokens: 5 },
                    },
                }),
            ),
    );
    const envelopeProvider = create(envelopeTransport.fetch);
    await expect(
        envelopeProvider.provider.evaluate(
            request,
            contextFor(envelopeProvider.binding.modelId),
        ),
    ).rejects.toThrow("Custom provider response was invalid (HTTP 200).");
    expect(envelopeTransport.requests).toHaveLength(4);

    const invalidScoreAnswers = answerWire.replace(
        '"score":1',
        '"score":0.999',
    );
    const scoreTransport = captureFetch(() =>
        response("vendor-model-v1", invalidScoreAnswers),
    );
    const scoreProvider = create(scoreTransport.fetch);
    await expect(
        scoreProvider.provider.evaluate(
            request,
            contextFor(scoreProvider.binding.modelId),
        ),
    ).rejects.toThrow("Custom provider response was invalid (HTTP 200).");
});
