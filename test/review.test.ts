import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runReview } from "@/src/index.ts";
import type { MeceCertificate } from "@/src/review/mece.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import { collectReviewInput } from "@/src/review/source.ts";
import type { Fetch, NoulQuestion } from "@/src/type/review/request.ts";
import { createClefTestTransport } from "@/test/clef-test-helpers.ts";
import { withTemporaryRepository } from "@/test/git-test-helpers.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";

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

const typeSafeFetchFor =
    (probability: number): Fetch =>
    async (_url, init) => {
        const request: { questions: Record<string, NoulQuestion> } = JSON.parse(
            String(init?.body),
        );
        return Response.json({
            answers: Object.fromEntries(
                Object.keys(request.questions).map((id) => [
                    id,
                    { type: "noul", noul: probability },
                ]),
            ),
            model: "jev-1.13.0",
            usage: { input_tokens: 1, output_tokens: 1 },
        });
    };

const installTypeSafeFetch = (fetcher: Fetch) =>
    spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
            async (
                input: Parameters<typeof globalThis.fetch>[0],
                init?: RequestInit,
            ) => fetcher(String(input), init),
            { preconnect: globalThis.fetch.preconnect },
        ),
    );

test("public API legacy options keep TypeSafe routing and reject incomplete responses", async () => {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const responses = [
        completeReviewAnswers(),
        completeReviewAnswers(),
        { F01_SHARED_MUTABLE_STATE: { type: "noul", noul: 0.1 } },
    ];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
            async (
                input: Parameters<typeof globalThis.fetch>[0],
                init?: RequestInit,
            ) => {
                requests.push({
                    url: String(input),
                    authorization: new Headers(init?.headers).get(
                        "authorization",
                    ),
                });
                return Response.json({
                    answers: responses.shift(),
                    model: "jev-1.13.0",
                    usage: { input_tokens: 1, output_tokens: 1 },
                });
            },
            { preconnect: globalThis.fetch.preconnect },
        ),
    );
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
        const outcomes = [
            await withTemporaryRepository((cwd) =>
                runReview({
                    cwd,
                    source: "project",
                    apiKey: "legacy-default-key",
                }),
            ),
            await withTemporaryRepository((cwd) =>
                runReview({
                    cwd,
                    source: "project",
                    apiKey: "legacy-custom-key",
                    apiUrl: "https://proxy.example/review/",
                }),
            ),
            await withTemporaryRepository((cwd) =>
                runReview({
                    cwd,
                    source: "project",
                    apiKey: "legacy-default-key",
                }),
            ),
        ];
        expect(outcomes.slice(0, 2)).toEqual([
            { status: "PASS", exitCode: 0 },
            { status: "PASS", exitCode: 0 },
        ]);
        expect(outcomes[2]).toMatchObject({
            status: "ERROR",
            exitCode: 2,
            message:
                "Audit incomplete: 20 obligation(s) in ERROR. Provider evaluation did not complete successfully.",
        });
        const incomplete = outcomes[2];
        if (!incomplete || incomplete.status !== "ERROR")
            throw new Error("Expected an incomplete MECE audit.");
        expect(incomplete.auditFailure?.certificate).toBe("not-issued");
        expect(requests).toEqual([
            {
                url: "https://api.typesafe.ai/v1/systemone",
                authorization: "Bearer legacy-default-key",
            },
            {
                url: "https://proxy.example/review/v1/systemone",
                authorization: "Bearer legacy-custom-key",
            },
            {
                url: "https://api.typesafe.ai/v1/systemone",
                authorization: "Bearer legacy-default-key",
            },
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
                writeFileSync(
                    join(cwd, "tracked.ts"),
                    "export const tracked = 2;\n",
                );
            });

            return runReview({
                cwd,
                source: "project",
                provider: cloudflareProvider,
                experimentalOptIn: true,
            });
        });

        expect(outcome).toEqual({
            status: "ERROR",
            exitCode: 2,
            message: "Review source snapshot changed or was altered.",
        });
        expect(transport.requests).toHaveLength(0);
    } finally {
        fetch.mockRestore();
        warn.mockRestore();
    }
});

test("review rejects changed membership after the audit", async () => {
    let cwd = "";
    let added = false;
    let fetchCalls = 0;
    const fetch = installTypeSafeFetch(async (_url, init) => {
        fetchCalls += 1;
        if (!added) {
            writeFileSync(
                join(cwd, "added.ts"),
                "export const added = true;\n",
            );
            added = true;
        }
        return typeSafeFetchFor(0.1)(
            "https://api.typesafe.ai/v1/systemone",
            init,
        );
    });
    const log = spyOn(console, "log").mockImplementation(() => {});

    try {
        const outcome = await withTemporaryRepository(async (repository) => {
            cwd = repository;
            return runReview({
                cwd,
                source: "project",
                apiKey: "membership-test-key",
            });
        });

        expect(outcome).toMatchObject({
            status: "ERROR",
            exitCode: 2,
            message: "Review source snapshot changed or was altered.",
        });
        if (outcome.status !== "ERROR")
            throw new Error("Expected snapshot failure.");
        expect(outcome.usageAttempts).toHaveLength(1);
        expect(fetchCalls).toBe(1);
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
    const publishedBundles: Array<readonly MeceCertificate[]> = [];
    let gateCalls = 0;
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
        const outcome = await withTemporaryRepository((cwd) =>
            runReviewRequest(
                {
                    input: collectReviewInput(cwd, "project", {
                        completeContext: true,
                    }),
                    apiKey: "snapshot-gate-test-key",
                    fetch: typeSafeFetchFor(0.95),
                    details: 1,
                },
                (bundle) => {
                    publishedBundles.push(bundle);
                },
                () => {
                    gateCalls += 1;
                    throw new Error("Snapshot changed before publication.");
                },
            ),
        );
        expect(outcome).toMatchObject({
            status: "ERROR",
            exitCode: 2,
            message: "Snapshot changed before publication.",
        });
        if (outcome.status !== "ERROR")
            throw new Error("Expected snapshot failure.");
        expect(outcome.usageAttempts).toHaveLength(2);
        expect(gateCalls).toBe(1);
        expect(publishedBundles).toHaveLength(0);
        const output = log.mock.calls.flat().join("\n");
        expect(output).toContain("Overall total provider usage:");
        expect(output).not.toContain("Audit integrity: verified");
        expect(output).not.toContain("BLOCK");
        expect(output).not.toContain("DETAIL");
    } finally {
        log.mockRestore();
    }
});

test("rejects a certificate destination inside the Git root when review starts in a subdirectory", async () => {
    const outcome = await withTemporaryRepository((repository) => {
        const subdirectory = join(repository, "nested");
        mkdirSync(subdirectory);
        return runReview({
            cwd: subdirectory,
            source: "project",
            certificatePath: join(repository, "certificate.json"),
            provider: { name: "cloudflare", model: "clef" },
        });
    });

    expect(outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: "Certificate output must be outside the audited repository.",
    });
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
    expectsApiKey(
        changed.status === "ERROR" ? changed.message : undefined,
        "NOULINT_API_KEY",
    );
});
