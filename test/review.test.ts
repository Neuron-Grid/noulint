import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runReview } from "@/src/index.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { collectReviewInput } from "@/src/review/source.ts";
import { createClefTestTransport } from "@/test/clef-test-helpers.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";
import { withTemporaryRepository } from "@/test/git-test-helpers.ts";

const cloudflareProvider = {
    name: "cloudflare",
    accountId: "0123456789abcdef0123456789abcdef",
    apiToken: "clef-review-fixture-token",
} as const;

const installClefFetch = (
    fetcher: ReturnType<typeof createClefTestTransport>["fetch"],
) =>
    spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
            async (
                input: Parameters<typeof globalThis.fetch>[0],
                init?: RequestInit,
            ) => fetcher(String(input), init),
            { preconnect: globalThis.fetch.preconnect },
        ),
    );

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

test("Cloudflare review rejects changed source before sending the audit", async () => {
    const transport = createClefTestTransport();
    const fetch = installClefFetch(transport.fetch);
    const warn = spyOn(console, "warn").mockImplementation(() => {});

    try {
        const outcome = await withTemporaryRepository(async (cwd) => {
            mkdirSync(join(cwd, "dist"));
            writeFileSync(join(cwd, "dist", "generated.ts"), "generated();\n");
            warn.mockImplementation(() => {
                writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
            });

            return runReview({ cwd, source: "project", provider: cloudflareProvider });
        });

        expect(outcome).toEqual({
            status: "ERROR",
            exitCode: 2,
            message: "Audit source snapshot changed during review; no result was accepted.",
        });
        expect(transport.requests).toHaveLength(0);
    } finally {
        fetch.mockRestore();
        warn.mockRestore();
    }
});

test("Cloudflare review rejects changed membership after the audit", async () => {
    const transport = createClefTestTransport();
    let cwd = "";
    let added = false;
    const fetch = installClefFetch((url, init) => {
        if (!added) {
            writeFileSync(join(cwd, "added.ts"), "export const added = true;\n");
            added = true;
        }
        return transport.fetch(url, init);
    });
    const log = spyOn(console, "log").mockImplementation(() => {});

    try {
        const outcome = await withTemporaryRepository(async (repository) => {
            cwd = repository;
            return runReview({
                cwd,
                source: "project",
                provider: cloudflareProvider,
            });
        });

        expect(outcome).toEqual({
            status: "ERROR",
            exitCode: 2,
            message: "Review request failed: Audit source snapshot changed during review; no result was accepted.",
        });
        expect(transport.requests.length).toBeGreaterThan(0);
        const output = log.mock.calls.flat().join("\n");
        expect(output).not.toContain("Audit integrity: verified");
        expect(output).not.toContain("PASS");
        expect(output).toContain("Overall total provider usage:");
    } finally {
        fetch.mockRestore();
        log.mockRestore();
    }
});

test("final snapshot gate runs before any baseline or detail certificate is published", async () => {
    const transport = createClefTestTransport({ answerById: { q0: 0.95 } });
    const certificates: unknown[] = [];
    let gateCalls = 0;
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
        const outcome = await withTemporaryRepository((cwd) => runReviewRequest({
            input: collectReviewInput(cwd, "project", { completeContext: true }),
            provider: cloudflareProvider,
            fetch: transport.fetch,
            details: 1,
        }, (certificate) => { certificates.push(certificate); }, () => {
            gateCalls += 1;
            throw new Error("Snapshot changed before publication.");
        }));
        expect(outcome).toEqual({ status: "ERROR", exitCode: 2, message: "Review request failed: Snapshot changed before publication." });
        expect(gateCalls).toBe(1);
        expect(certificates).toHaveLength(0);
        const output = log.mock.calls.flat().join("\n");
        expect(output).toContain("Overall total provider usage:");
        expect(output).not.toContain("Audit integrity: verified");
        expect(output).not.toContain("BLOCK");
        expect(output).not.toContain("DETAIL");
    } finally {
        log.mockRestore();
    }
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
