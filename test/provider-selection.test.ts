import { expect, test } from "bun:test";

import { resolveApiConfig } from "@/src/config/api-config.ts";
import type { ReviewOptions } from "@/src/index.ts";
import {
    ACCOUNT_ID,
    CLOUDFLARE_TOKEN,
    captureHttp,
    runReviewInTemporaryRepository,
    successfulResponse,
    TYPESAFE_KEY,
} from "@/test/provider-test-helpers.ts";

test("environment selects TypeSafe by default and Cloudflare only when named", () => {
    expect(
        resolveApiConfig({
            TYPESAFE_API_KEY: ` ${TYPESAFE_KEY} `,
            CLOUDFLARE_ACCOUNT_ID: "not-a-cloudflare-account-id",
            CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
            NOULINT_CLOUDFLARE_MODEL: "unselected-model-is-ignored",
        }),
    ).toEqual({
        apiKey: TYPESAFE_KEY,
        apiKeyEnvironmentVariable: "TYPESAFE_API_KEY",
        apiUrl: "https://api.typesafe.ai",
    });

    expect(
        resolveApiConfig({
            NOULINT_PROVIDER: "cloudflare",
            TYPESAFE_API_KEY: TYPESAFE_KEY,
            CLOUDFLARE_ACCOUNT_ID: ` ${ACCOUNT_ID} `,
            CLOUDFLARE_API_TOKEN: ` ${CLOUDFLARE_TOKEN} `,
        }),
    ).toEqual({
        apiKey: undefined,
        provider: {
            name: "cloudflare",
            accountId: ACCOUNT_ID,
            apiToken: CLOUDFLARE_TOKEN,
            model: "clef",
        },
    });

    expect(
        resolveApiConfig({
            NOULINT_PROVIDER: "cloudflare",
            CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
            CLOUDFLARE_API_TOKEN: CLOUDFLARE_TOKEN,
            NOULINT_CLOUDFLARE_MODEL: "clef-flash",
        }).provider,
    ).toEqual({
        name: "cloudflare",
        accountId: ACCOUNT_ID,
        apiToken: CLOUDFLARE_TOKEN,
        model: "clef-flash",
    });
});

test("public TypeSafe and legacy options send complete reviews to their configured URLs", async () => {
    const http = captureHttp((index, request) =>
        successfulResponse(request, index === 1 ? 0.95 : 0.1),
    );
    const cases = [
        {
            connectionOptions: {
                provider: {
                    name: "typesafe",
                    apiKey: "explicit-typesafe-fixture-key",
                    apiUrl: "https://explicit-proxy.example/review/",
                },
            },
            url: "https://explicit-proxy.example/review/v1/systemone",
            authorization: "Bearer explicit-typesafe-fixture-key",
        },
        {
            connectionOptions: {
                apiKey: "legacy-typesafe-fixture-key",
                apiUrl: "https://legacy-proxy.example/review",
            },
            url: "https://legacy-proxy.example/review/v1/systemone",
            authorization: "Bearer legacy-typesafe-fixture-key",
        },
    ] satisfies Array<{
        connectionOptions: Pick<
            ReviewOptions,
            "apiKey" | "apiUrl" | "provider"
        >;
        url: string;
        authorization: string;
    }>;

    try {
        const outcomes = [];
        for (const { connectionOptions } of cases) {
            outcomes.push(
                await runReviewInTemporaryRepository("diff", connectionOptions),
            );
        }

        expect(outcomes).toEqual([
            { status: "PASS", exitCode: 0 },
            { status: "BLOCK", exitCode: 1 },
        ]);
        expect(http.requests).toHaveLength(2);
        expect(
            http.requests.map(({ url, authorization }) => ({
                url,
                authorization,
            })),
        ).toEqual(
            cases.map(({ url, authorization }) => ({ url, authorization })),
        );
        expect(http.requests.map(({ body }) => JSON.parse(body).model)).toEqual(
            ["jev-1.13.0", "jev-1.13.0"],
        );
    } finally {
        http.restore();
    }
});

test("public provider options reject each legacy connection field when combined", async () => {
    const http = captureHttp();
    const nestedKey = "nested-provider-conflict-fixture-key";
    const provider = {
        name: "typesafe",
        apiKey: nestedKey,
        apiUrl: "https://nested-proxy.example/review",
    } satisfies NonNullable<ReviewOptions["provider"]>;
    const legacyOptions = [
        { apiKey: "legacy-provider-conflict-key" },
        { apiUrl: "https://legacy-proxy.example/review" },
        { apiKeyEnvironmentVariable: "NOULINT_API_KEY" },
    ] satisfies Array<
        Pick<ReviewOptions, "apiKey" | "apiKeyEnvironmentVariable" | "apiUrl">
    >;

    try {
        for (const legacy of legacyOptions) {
            const outcome = await runReviewInTemporaryRepository("diff", {
                provider,
                ...legacy,
            });

            expect(outcome).toEqual({
                status: "ERROR",
                exitCode: 2,
                message:
                    "Do not combine provider options with legacy apiKey, apiUrl, or apiKeyEnvironmentVariable.",
            });
            expect(JSON.stringify(outcome)).not.toContain(nestedKey);
            expect(JSON.stringify(outcome)).not.toContain(
                "legacy-provider-conflict-key",
            );
        }

        expect(http.requests).toHaveLength(0);
    } finally {
        http.restore();
    }
});
