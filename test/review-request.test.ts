import { expect, test } from "bun:test";
import { createTypeSafeSystemOneProvider } from "@/src/adapters/providers/typesafe.ts";
import type { ReviewInput } from "@/src/adapters/source.ts";
import { createAuditRequest } from "@/src/engine/request.ts";
import type { ReviewOutput } from "@/src/reporting/model.ts";
import { MeceFinalizationError } from "@/src/review/client.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { binding } from "@/test/mece-test-helpers.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";

/** Collects every report line a run writes through its output. */
const collectOutput = () => {
    const lines: string[] = [];
    const write: ReviewOutput = ({ message }) => {
        lines.push(message);
    };
    return { lines, write };
};

/** The rejection of an operation, or undefined when it resolves. */
const failureOf = (operation: Promise<unknown>) =>
    operation.then(
        () => undefined,
        (error: unknown) => error,
    );

const REVIEW_INPUT: ReviewInput = {
    source: "staged",
    labels: {
        change: "staged",
        noChanges: "No staged changes.",
        noReviewableChanges: "No reviewable staged source changes.",
        noDiff: "No reviewable staged diff.",
    },
    changedPaths: ["tracked.ts"],
    reviewablePaths: ["tracked.ts"],
    diff: "diff --git a/tracked.ts b/tracked.ts\n+export const value = 2;\n",
    sourceContext: [
        {
            path: "tracked.ts",
            content: "export const value = 2;\n",
            truncated: false,
        },
    ],
    skippedSensitive: [],
    skippedGenerated: [],
    skippedUnsupported: [],
};

const runMockedTypeSafeOutcomes = async () => {
    const apiKey = "test-api-key-not-a-secret";
    const authorizationHeaders: string[] = [];
    const requestUrls: string[] = [];
    const requestModels: string[] = [];
    const { lines: output, write } = collectOutput();
    const response =
        (probability: number) =>
        async (input: string, init?: RequestInit): Promise<Response> => {
            authorizationHeaders.push(
                new Headers(init?.headers).get("authorization") ?? "",
            );
            requestUrls.push(input);
            const requestBody: { model: string } = JSON.parse(
                String(init?.body),
            );
            requestModels.push(requestBody.model);
            return Response.json({
                answers: completeReviewAnswers({
                    F01_SHARED_MUTABLE_STATE: { noul: probability },
                }),
                model: "jev-1.13.0",
                usage: { input_tokens: 1, output_tokens: 1 },
            });
        };

    const pass = await runReviewRequest(
        { input: REVIEW_INPUT, apiKey: `  ${apiKey}  `, fetch: response(0.1) },
        undefined,
        undefined,
        write,
    );
    const block = await runReviewRequest(
        { input: REVIEW_INPUT, apiKey, fetch: response(0.95) },
        undefined,
        undefined,
        write,
    );
    const failed = await runReviewRequest(
        {
            input: REVIEW_INPUT,
            apiKey,
            fetch: async () =>
                Response.json(
                    { error: `request rejected for ${apiKey}` },
                    { status: 400 },
                ),
        },
        undefined,
        undefined,
        write,
    );

    return {
        apiKey,
        authorizationHeaders,
        requestUrls,
        requestModels,
        output,
        pass,
        block,
        failed,
    };
};

test("mocked TypeSafe responses map to exit codes 0, 1, and 2", async () => {
    const {
        apiKey,
        authorizationHeaders,
        requestUrls,
        requestModels,
        output,
        pass,
        block,
        failed,
    } = await runMockedTypeSafeOutcomes();
    expect(pass.exitCode).toBe(0);
    expect(block.exitCode).toBe(1);
    expect(failed.exitCode).toBe(2);
    expect(authorizationHeaders).toEqual([
        `Bearer ${apiKey}`,
        `Bearer ${apiKey}`,
    ]);
    expect(requestUrls).toEqual([
        "https://api.typesafe.ai/v1/systemone",
        "https://api.typesafe.ai/v1/systemone",
    ]);
    expect(requestModels).toEqual(["jev-latest", "jev-latest"]);
    expect(JSON.stringify(failed)).not.toContain(apiKey);
    expect(output.join("\n")).not.toContain(apiKey);
});

test("post-evaluation certificate failure retains every provider attempt", async () => {
    const sentBodies: string[] = [];
    const provider = createTypeSafeSystemOneProvider({
        binding,
        apiKey: "test-api-key",
        fetch: async (_url, init) => {
            sentBodies.push(String(init?.body));
            const body: { questions: Record<string, { type: "noul" }> } =
                JSON.parse(String(init?.body));
            return Response.json({
                answers: Object.fromEntries(
                    Object.keys(body.questions).map((id) => [
                        id,
                        { type: "noul", noul: 0.1 },
                    ]),
                ),
                model: "jev-1.13.0",
                usage: {
                    input_tokens: Number.MAX_SAFE_INTEGER,
                    output_tokens: 1,
                },
            });
        },
    });
    const request = createAuditRequest({ binding, provider });
    const questions = Object.fromEntries(
        Array.from({ length: 30 }, (_, index) => [
            `q${index}`,
            { type: "noul" as const, instructions: "x".repeat(2_000) },
        ]),
    );
    const failure = await failureOf(
        request(
            REVIEW_INPUT,
            { partitioned: false },
            { questionOverride: questions },
        ),
    );
    expect(sentBodies).toHaveLength(2);
    expect(failure).toBeInstanceOf(MeceFinalizationError);
    if (!(failure instanceof MeceFinalizationError))
        throw new Error("Expected finalization failure.");
    expect(failure.attempts).toEqual(
        [1, 2].map(() => ({
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: {
                unit: "tokens",
                input: Number.MAX_SAFE_INTEGER,
                output: 1,
            },
        })),
    );
    expect(failure.message).toContain("no complete certificate");
});

test("unrepresentable usage totals suppress publication without losing the retry ledger", async () => {
    const sentBodies: string[] = [];
    const publications: (readonly unknown[])[] = [];
    const { lines: output, write } = collectOutput();
    const usage = {
        input_tokens: Number.MAX_SAFE_INTEGER,
        output_tokens: 1,
    };
    const outcome = await runReviewRequest(
        {
            input: REVIEW_INPUT,
            apiKey: "test-api-key",
            fetch: async (_url, init) => {
                sentBodies.push(String(init?.body));
                return sentBodies.length === 1
                    ? Response.json({ usage }, { status: 429 })
                    : Response.json({
                          answers: completeReviewAnswers(),
                          model: "jev-1.13.0",
                          usage,
                      });
            },
        },
        (certificates) => {
            publications.push(certificates);
        },
        undefined,
        write,
    );
    expect(outcome.status).toBe("ERROR");
    expect(publications).toEqual([]);
    expect(sentBodies).toHaveLength(2);
    if (outcome.status !== "ERROR") throw new Error("Expected audit failure.");
    expect(outcome.usageAttempts).toEqual([
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "failed",
            httpStatus: 429,
            usage: {
                unit: "tokens",
                input: Number.MAX_SAFE_INTEGER,
                output: 1,
            },
        },
        {
            phase: "evaluation",
            attempt: 2,
            retry: true,
            outcome: "succeeded",
            httpStatus: 200,
            usage: {
                unit: "tokens",
                input: Number.MAX_SAFE_INTEGER,
                output: 1,
            },
        },
    ]);
    expect(output.join("\n")).toContain("only the attempt ledger is available");
    expect(output.join("\n")).not.toContain("Total provider usage:");
    expect(output.join("\n")).not.toContain("Audit integrity: verified");
});

test("custom HTTPS endpoint uses its key and preserves the SDK path and model", async () => {
    const apiKey = "custom-endpoint-secret-key";
    const apiUrl = "https://127.0.0.1:8443/proxy/";
    const authorizationHeaders: string[] = [];
    const requestUrls: string[] = [];
    const requestModels: string[] = [];
    const redirects: Array<RequestInit["redirect"]> = [];
    const { lines: output, write } = collectOutput();
    const fetchResponse = async (
        input: string,
        init?: RequestInit,
    ): Promise<Response> => {
        authorizationHeaders.push(
            new Headers(init?.headers).get("authorization") ?? "",
        );
        requestUrls.push(input);
        redirects.push(init?.redirect);
        const requestBody: { model: string } = JSON.parse(String(init?.body));
        requestModels.push(requestBody.model);
        return Response.json({
            answers: completeReviewAnswers(),
            model: "jev-1.13.0",
            usage: { input_tokens: 1, output_tokens: 1 },
        });
    };

    const passed = await runReviewRequest(
        { input: REVIEW_INPUT, apiKey, apiUrl, fetch: fetchResponse },
        undefined,
        undefined,
        write,
    );
    const failed = await runReviewRequest(
        {
            input: REVIEW_INPUT,
            apiKey,
            apiUrl,
            fetch: async () =>
                Response.json(
                    { error: `request rejected for ${apiKey}` },
                    { status: 400 },
                ),
        },
        undefined,
        undefined,
        write,
    );

    expect(passed.exitCode).toBe(0);
    expect(failed.exitCode).toBe(2);

    expect(requestUrls).toEqual(["https://127.0.0.1:8443/proxy/v1/systemone"]);
    expect(authorizationHeaders).toEqual([`Bearer ${apiKey}`]);
    expect(requestModels).toEqual(["jev-latest"]);
    expect(redirects).toEqual(["error"]);
    expect(JSON.stringify(failed)).not.toContain(apiKey);
    expect(output.join("\n")).not.toContain(apiKey);
});

test("unsafe API URLs fail before fetch and do not echo their raw value", async () => {
    const unsafeApiUrls = [
        "",
        "http://proxy.example",
        "https://user:do-not-echo@proxy.example",
        "https://@proxy.example",
        "https://proxy.example:99999",
        "https://proxy.example/path with whitespace",
        "https://proxy.example/path\\segment",
        "https://proxy.example/path\tsegment",
        "https://proxy.example?",
        "https://proxy.example#",
    ];
    const fetchedUrls: string[] = [];

    for (const apiUrl of unsafeApiUrls) {
        const outcome = await runReviewRequest(
            {
                input: REVIEW_INPUT,
                apiKey: "test-api-key",
                apiUrl,
                fetch: async (url) => {
                    fetchedUrls.push(url);
                    return Response.json({});
                },
            },
            undefined,
            undefined,
            collectOutput().write,
        );

        expect(outcome.status).toBe("ERROR");
        expect(outcome.exitCode).toBe(2);
        if (outcome.status !== "ERROR") {
            throw new Error("Expected an unsafe API URL to fail.");
        }
        expect(outcome.message).not.toContain("do-not-echo");
        if (apiUrl.length > 0) {
            expect(outcome.message).not.toContain(apiUrl);
        }
    }

    expect(fetchedUrls).toEqual([]);
});

test("redirect failures use error mode and become redacted request errors", async () => {
    const apiKey = "redirect-secret-key";
    const redirectModes: Array<RequestInit["redirect"]> = [];
    const outcome = await runReviewRequest(
        {
            input: REVIEW_INPUT,
            apiKey,
            fetch: async (_input, init) => {
                redirectModes.push(init?.redirect);
                if (init?.redirect === "error") {
                    throw new Error(`redirect rejected for ${apiKey}`);
                }

                return Response.redirect("https://redirect.example");
            },
        },
        undefined,
        undefined,
        collectOutput().write,
    );

    expect(redirectModes.length).toBeGreaterThan(0);
    expect(redirectModes.every((mode) => mode === "error")).toBe(true);
    expect(outcome.status).toBe("ERROR");
    expect(outcome.exitCode).toBe(2);
    expect(JSON.stringify(outcome)).not.toContain(apiKey);
});

test("asynchronous snapshot gate completes before certificate or verdict publication", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const publications: unknown[] = [];
    const { lines, write } = collectOutput();
    const pending = runReviewRequest(
        {
            input: REVIEW_INPUT,
            apiKey: "test-api-key-not-a-secret",
            fetch: async () =>
                Response.json({
                    answers: completeReviewAnswers(),
                    model: "jev-1.13.0",
                    usage: { input_tokens: 1, output_tokens: 1 },
                }),
        },
        (certificates) => {
            publications.push(certificates);
        },
        async () => {
            entered.resolve();
            await release.promise;
            throw new Error("Source changed during asynchronous collection.");
        },
        write,
    );
    await entered.promise;
    try {
        expect(publications).toEqual([]);
        expect(lines).toEqual([]);
    } finally {
        release.resolve();
    }
    const outcome = await pending;
    expect(outcome).toMatchObject({
        status: "ERROR",
        exitCode: 2,
        message: "Source changed during asynchronous collection.",
    });
    expect(publications).toEqual([]);
    expect(lines.some((line) => line.startsWith("F01"))).toBe(false);
});
