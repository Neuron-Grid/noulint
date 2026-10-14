import { expect, test } from "bun:test";

import {
    requireProviderCredentials,
    resolveApiUrl,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import type { ReviewProvider } from "@/src/type/api/config.ts";

const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";

test("each provider resolves its own options without reading the environment", () => {
    expect(resolveReviewProvider({ apiKey: " key " })).toEqual({
        name: "typesafe",
        apiKey: "key",
        apiUrl: "https://api.typesafe.ai",
        apiKeyEnvironmentVariable: "TYPESAFE_API_KEY",
    });
    expect(
        resolveReviewProvider({
            provider: { name: "typesafe", apiUrl: "https://example.test/" },
        }),
    ).toEqual({
        name: "typesafe",
        apiKey: undefined,
        apiUrl: "https://example.test",
        apiKeyEnvironmentVariable: "NOULINT_API_KEY",
    });
    expect(
        resolveReviewProvider({
            provider: {
                name: "cloudflare",
                accountId: ` ${ACCOUNT_ID} `,
                apiToken: " token ",
            },
        }),
    ).toEqual({
        name: "cloudflare",
        accountId: ACCOUNT_ID,
        apiToken: "token",
        model: "clef",
    });
});

test("an unknown provider or mixed legacy options fail before credentials are read", () => {
    expect(() =>
        resolveReviewProvider({
            provider: { name: "unknown" } as unknown as ReviewProvider,
        }),
    ).toThrow("Invalid review provider. Use typesafe or cloudflare.");
    expect(() =>
        resolveReviewProvider({
            provider: { name: "cloudflare" },
            apiKey: "legacy",
        }),
    ).toThrow(
        "Do not combine provider options with legacy apiKey, apiUrl, or apiKeyEnvironmentVariable.",
    );
});

test("only the selected provider's credentials are required", () => {
    expect(() => requireProviderCredentials(resolveReviewProvider({}))).toThrow(
        "Missing TYPESAFE_API_KEY. Set it in the environment before a review is required.",
    );
    expect(() =>
        requireProviderCredentials(
            resolveReviewProvider({ provider: { name: "cloudflare" } }),
        ),
    ).toThrow(
        "Missing CLOUDFLARE_ACCOUNT_ID. Set it before a review is required.",
    );
    expect(() =>
        requireProviderCredentials(
            resolveReviewProvider({
                provider: { name: "cloudflare", accountId: ACCOUNT_ID },
            }),
        ),
    ).toThrow(
        "Missing CLOUDFLARE_API_TOKEN. Set it before a review is required.",
    );
    expect(
        requireProviderCredentials(
            resolveReviewProvider({
                provider: {
                    name: "cloudflare",
                    accountId: ACCOUNT_ID,
                    apiToken: "token",
                },
            }),
        ),
    ).toEqual({
        name: "cloudflare",
        accountId: ACCOUNT_ID,
        apiToken: "token",
        model: "clef",
    });
});

test("API URLs must be credential-free HTTPS URLs without query or fragment", () => {
    expect(resolveApiUrl()).toBe("https://api.typesafe.ai");
    expect(resolveApiUrl("https://Example.test/base///")).toBe(
        "https://example.test/base",
    );
    for (const invalid of [
        "",
        "http://example.test",
        "https://user@example.test",
        "https://example.test:/",
        "https://example.test/?q",
        "https://example.test/#f",
        "https://exa mple.test",
        "https://example.test\\path",
        "https:///path",
    ]) {
        expect(() => resolveApiUrl(invalid)).toThrow(
            "Invalid NOULINT_API_URL. Use an absolute HTTPS URL without credentials, query, or fragment.",
        );
    }
});
