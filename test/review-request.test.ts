import { expect, spyOn, test } from "bun:test";

import { runReviewRequest } from "@/src/review/request.ts";
import type { ReviewInput } from "@/src/review/source.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";

const captureReviewOutput = (output: string[]) => {
    const log = spyOn(console, "log").mockImplementation((message) => {
        output.push(String(message));
    });
    const warn = spyOn(console, "warn").mockImplementation((message) => {
        output.push(String(message));
    });
    const error = spyOn(console, "error").mockImplementation((message) => {
        output.push(String(message));
    });

    return () => {
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
    };
};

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

test("mocked TypeSafe responses map to exit codes 0, 1, and 2", async () => {
    const apiKey = "test-api-key-not-a-secret";
    const authorizationHeaders: string[] = [];
    const requestUrls: string[] = [];
    const requestModels: string[] = [];
    const output: string[] = [];
    const restoreOutput = captureReviewOutput(output);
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
                answers: completeReviewAnswers({ F01_SHARED_MUTABLE_STATE: { noul: probability } }),
                model: "mock-model",
                usage: { input_tokens: 1, output_tokens: 1 },
            });
        };

    try {
        const pass = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey: `  ${apiKey}  `,
            fetch: response(0.1),
        });
        const block = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey,
            fetch: response(0.95),
        });
        const failed = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey,
            fetch: async () =>
                Response.json(
                    { error: `request rejected for ${apiKey}` },
                    { status: 400 },
                ),
        });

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
    } finally {
        restoreOutput();
    }
});

test("custom HTTPS endpoint uses its key and preserves the SDK path and model", async () => {
    const apiKey = "custom-endpoint-secret-key";
    const apiUrl = "https://127.0.0.1:8443/proxy/";
    const authorizationHeaders: string[] = [];
    const requestUrls: string[] = [];
    const requestModels: string[] = [];
    const redirects: Array<RequestInit["redirect"]> = [];
    const output: string[] = [];
    const restoreOutput = captureReviewOutput(output);
    const fetchResponse = async (
        input: string,
        init?: RequestInit,
    ): Promise<Response> => {
        authorizationHeaders.push(
            new Headers(init?.headers).get("authorization") ?? "",
        );
        requestUrls.push(input);
        redirects.push(init?.redirect);
        const requestBody: { model: string } = JSON.parse(
            String(init?.body),
        );
        requestModels.push(requestBody.model);
        return Response.json({
            answers: completeReviewAnswers(),
            model: "mock-model",
            usage: { input_tokens: 1, output_tokens: 1 },
        });
    };

    let failed: Awaited<ReturnType<typeof runReviewRequest>>;
    try {
        const passed = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey,
            apiUrl,
            fetch: fetchResponse,
        });
        failed = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey,
            apiUrl,
            fetch: async () =>
                Response.json(
                    { error: `request rejected for ${apiKey}` },
                    { status: 400 },
                ),
        });

        expect(passed.exitCode).toBe(0);
        expect(failed.exitCode).toBe(2);
    } finally {
        restoreOutput();
    }

    expect(requestUrls).toEqual([
        "https://127.0.0.1:8443/proxy/v1/systemone",
    ]);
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
    let fetchCalls = 0;

    for (const apiUrl of unsafeApiUrls) {
        const outcome = await runReviewRequest({
            input: REVIEW_INPUT,
            apiKey: "test-api-key",
            apiUrl,
            fetch: async () => {
                fetchCalls += 1;
                return Response.json({});
            },
        });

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

    expect(fetchCalls).toBe(0);
});

test("redirect failures use error mode and become redacted request errors", async () => {
    const apiKey = "redirect-secret-key";
    let redirectMode: RequestInit["redirect"];
    const outcome = await runReviewRequest({
        input: REVIEW_INPUT,
        apiKey,
        fetch: async (_input, init) => {
            redirectMode = init?.redirect;
            if (init?.redirect === "error") {
                throw new Error(`redirect rejected for ${apiKey}`);
            }

            return Response.redirect("https://redirect.example");
        },
    });

    expect(redirectMode).toBe("error");
    expect(outcome.status).toBe("ERROR");
    expect(outcome.exitCode).toBe(2);
    expect(JSON.stringify(outcome)).not.toContain(apiKey);
});

