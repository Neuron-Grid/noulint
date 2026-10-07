import { expect, spyOn, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runReview } from "@/src/index.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";
import { withTemporaryRepository } from "@/test/git-test-helpers.ts";

const expectsApiKey = (
    message: string | undefined,
    apiKeyEnvironmentVariable = "TYPESAFE_API_KEY",
): void => {
    expect(message).toContain(`Missing ${apiKeyEnvironmentVariable}`);
};

test("public API legacy options keep TypeSafe routing and reject incomplete responses", async () => {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const responses = [
        completeReviewAnswers(),
        completeReviewAnswers(),
        { F01_SHARED_MUTABLE_STATE: { type: "noul", noul: 0.1 } },
    ];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(
        async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
            requests.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
            return Response.json({
                answers: responses.shift(),
                model: "fixture-model",
                usage: { input_tokens: 1, output_tokens: 1 },
            });
        },
        { preconnect: globalThis.fetch.preconnect },
    ));
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
        const outcomes = [
            await withTemporaryRepository((cwd) => runReview({ cwd, source: "project", apiKey: "legacy-default-key" })),
            await withTemporaryRepository((cwd) => runReview({ cwd, source: "project", apiKey: "legacy-custom-key", apiUrl: "https://proxy.example/review/" })),
            await withTemporaryRepository((cwd) => runReview({ cwd, source: "project", apiKey: "legacy-default-key" })),
        ];
        expect(outcomes).toEqual([
            { status: "PASS", exitCode: 0 },
            { status: "PASS", exitCode: 0 },
            { status: "ERROR", exitCode: 2, message: "Review request failed: Review response answer IDs do not match the request." },
        ]);
        expect(requests).toEqual([
            { url: "https://api.typesafe.ai/v1/systemone", authorization: "Bearer legacy-default-key" },
            { url: "https://proxy.example/review/v1/systemone", authorization: "Bearer legacy-custom-key" },
            { url: "https://api.typesafe.ai/v1/systemone", authorization: "Bearer legacy-default-key" },
        ]);
    } finally {
        fetch.mockRestore();
        log.mockRestore();
    }
});

test("programmatic detail limits are validated before input collection", async () => {
    const outcome = await withTemporaryRepository((cwd) =>
        runReview({ cwd, source: "project", details: -1 }),
    );

    expect(outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: "--details requires a non-negative safe integer or all.",
    });
});

test("project source is sent without requiring a diff", async () => {
    const outcome = await withTemporaryRepository((cwd) =>
        runReview({ cwd, source: "project" }),
    );

    expect(outcome.status).toBe("ERROR");
    expectsApiKey(outcome.status === "ERROR" ? outcome.message : undefined);
});

test("deletion-only git diff is sent without source context", async () => {
    const outcome = await withTemporaryRepository((cwd) => {
        rmSync(join(cwd, "tracked.ts"));
        return runReview({ cwd, source: "diff" });
    });

    expect(outcome.status).toBe("ERROR");
    expectsApiKey(outcome.status === "ERROR" ? outcome.message : undefined);
});

test("a custom endpoint key is required only when content needs sending", async () => {
    const apiUrl = "https://proxy.example/review";
    const noChanges = await withTemporaryRepository((cwd) =>
        runReview({
            cwd,
            source: "diff",
            apiKeyEnvironmentVariable: "NOULINT_API_KEY",
            apiUrl,
        }),
    );

    expect(noChanges.status).toBe("PASS");

    const changed = await withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        return runReview({
            cwd,
            source: "diff",
            apiKeyEnvironmentVariable: "NOULINT_API_KEY",
            apiUrl,
        });
    });

    expect(changed.status).toBe("ERROR");
    expectsApiKey(changed.status === "ERROR" ? changed.message : undefined, "NOULINT_API_KEY");
});
