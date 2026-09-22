import { expect, spyOn, test } from "bun:test";

import { runReviewRequest } from "../src/review-request.ts";
import type { ReviewInput } from "../src/review-source.ts";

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
};

test("mocked TypeSafe responses map to exit codes 0, 1, and 2", async () => {
    const apiKey = "test-api-key-not-a-secret";
    const authorizationHeaders: string[] = [];
    const requestUrls: string[] = [];
    const requestModels: string[] = [];
    const output: string[] = [];
    const previousBaseUrl = process.env.TYPESAFE_BASE_URL;
    const previousModel = process.env.TYPESAFE_DEFAULT_MODEL;
    const log = spyOn(console, "log").mockImplementation((message) => {
        output.push(String(message));
    });
    const warn = spyOn(console, "warn").mockImplementation((message) => {
        output.push(String(message));
    });
    const error = spyOn(console, "error").mockImplementation((message) => {
        output.push(String(message));
    });
    const response =
        (probability: number) =>
        async (input: string, init?: RequestInit): Promise<Response> => {
            authorizationHeaders.push(
                new Headers(init?.headers).get("authorization") ?? "",
            );
            requestUrls.push(input);
            requestModels.push(
                (JSON.parse(String(init?.body)) as { model: string }).model,
            );
            return Response.json({
                answers: { TEST_RULE: { noul: probability } },
                model: "mock-model",
                usage: { input_tokens: 1, output_tokens: 1 },
            });
        };

    try {
        process.env.TYPESAFE_BASE_URL = "https://example.invalid";
        process.env.TYPESAFE_DEFAULT_MODEL = "untrusted-model";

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
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();

        if (previousBaseUrl === undefined) {
            delete process.env.TYPESAFE_BASE_URL;
        } else {
            process.env.TYPESAFE_BASE_URL = previousBaseUrl;
        }

        if (previousModel === undefined) {
            delete process.env.TYPESAFE_DEFAULT_MODEL;
        } else {
            process.env.TYPESAFE_DEFAULT_MODEL = previousModel;
        }
    }
});

