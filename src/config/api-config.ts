import type {
    ApiKeyEnvironmentVariable,
    ResolvedReviewProvider,
    ReviewConnectionOptions,
    ReviewProvider,
} from "@/src/type/api/config.ts";

export type { ApiKeyEnvironmentVariable } from "@/src/type/api/config.ts";

export const DEFAULT_API_URL = "https://api.typesafe.ai";

const INVALID_API_URL_MESSAGE =
    "Invalid NOULINT_API_URL. Use an absolute HTTPS URL without credentials, query, or fragment.";

export const resolveApiUrl = (apiUrl?: string) => {
    if (apiUrl === undefined) {
        return DEFAULT_API_URL;
    }

    const hasInvalidCharacters = /[\s\p{Cc}\\]/u.test(apiUrl);
    const hasQueryOrFragment = /[?#]/u.test(apiUrl);
    const hasHttpsAuthority = /^https:\/\//iu.test(apiUrl);
    const hasInvalidApiUrl =
        apiUrl.length === 0 ||
        hasInvalidCharacters ||
        hasQueryOrFragment ||
        !hasHttpsAuthority;

    if (hasInvalidApiUrl) {
        throw new Error(INVALID_API_URL_MESSAGE);
    }

    const authorityAndPath = apiUrl.slice(8);
    const pathStart = authorityAndPath.indexOf("/");
    const authority =
        pathStart === -1
            ? authorityAndPath
            : authorityAndPath.slice(0, pathStart);
    const hasInvalidAuthority =
        authority.length === 0 ||
        authority.includes("@") ||
        authority.endsWith(":");

    if (hasInvalidAuthority) {
        throw new Error(INVALID_API_URL_MESSAGE);
    }

    let parsedUrl: URL;
    try {
        parsedUrl = new URL(apiUrl);
    } catch {
        throw new Error(INVALID_API_URL_MESSAGE);
    }

    if (
        parsedUrl.protocol !== "https:" ||
        !parsedUrl.hostname ||
        parsedUrl.username ||
        parsedUrl.password
    ) {
        throw new Error(INVALID_API_URL_MESSAGE);
    }

    return parsedUrl.href.replace(/\/+$/u, "");
};

export const resolveCloudflareAccountId = (value?: string) => {
    const accountId = value?.trim();
    if (!accountId) return undefined;
    if (!/^[a-f0-9]{32}$/iu.test(accountId)) {
        throw new Error(
            "Invalid CLOUDFLARE_ACCOUNT_ID. Use the 32-character hexadecimal account ID.",
        );
    }
    return accountId;
};

export const resolveClefModel = (model: string = "clef") => {
    if (model !== "clef" && model !== "clef-flash") {
        throw new Error(
            "Invalid NOULINT_CLOUDFLARE_MODEL. Use clef or clef-flash.",
        );
    }
    return model;
};

type TypesafeProvider = Extract<ReviewProvider, { name: "typesafe" }>;
type CloudflareProvider = Extract<ReviewProvider, { name: "cloudflare" }>;

/**
 * Normalizes the two accepted option forms to one provider request. Legacy
 * top-level `apiKey`/`apiUrl` options are the TypeSafe provider; they cannot be
 * combined with an explicit provider object.
 */
const requestedProvider = (
    options: ReviewConnectionOptions,
): {
    provider: ReviewProvider;
    apiKeyEnvironmentVariable?: ApiKeyEnvironmentVariable;
} => {
    const { provider, apiKey, apiUrl, apiKeyEnvironmentVariable } = options;
    if (provider === undefined) {
        return {
            provider: {
                name: "typesafe",
                ...(apiKey === undefined ? {} : { apiKey }),
                ...(apiUrl === undefined ? {} : { apiUrl }),
            },
            ...(apiKeyEnvironmentVariable === undefined
                ? {}
                : { apiKeyEnvironmentVariable }),
        };
    }
    if (
        apiKey !== undefined ||
        apiUrl !== undefined ||
        apiKeyEnvironmentVariable !== undefined
    ) {
        throw new Error(
            "Do not combine provider options with legacy apiKey, apiUrl, or apiKeyEnvironmentVariable.",
        );
    }
    return { provider };
};

const resolveTypesafeProvider = (
    provider: TypesafeProvider,
    apiKeyEnvironmentVariable: ApiKeyEnvironmentVariable | undefined,
): ResolvedReviewProvider => ({
    name: "typesafe",
    apiKey: provider.apiKey?.trim(),
    apiUrl: resolveApiUrl(provider.apiUrl),
    apiKeyEnvironmentVariable:
        apiKeyEnvironmentVariable ??
        (provider.apiUrl === undefined
            ? "TYPESAFE_API_KEY"
            : "NOULINT_API_KEY"),
});

const resolveCloudflareProvider = (
    provider: CloudflareProvider,
): ResolvedReviewProvider => ({
    name: "cloudflare",
    accountId: resolveCloudflareAccountId(provider.accountId),
    apiToken: provider.apiToken?.trim(),
    model: resolveClefModel(provider.model),
});

/** Resolves explicit provider options without reading process environment or requiring credentials. */
export const resolveReviewProvider = (options: ReviewConnectionOptions) => {
    const { provider, apiKeyEnvironmentVariable } = requestedProvider(options);
    if (provider.name === "cloudflare") {
        return resolveCloudflareProvider(provider);
    }
    if (provider.name !== "typesafe") {
        throw new Error("Invalid review provider. Use typesafe or cloudflare.");
    }
    return resolveTypesafeProvider(provider, apiKeyEnvironmentVariable);
};

/** Requires only the selected provider's credentials, immediately before a review is sent. */
export const requireProviderCredentials = (
    provider: ResolvedReviewProvider,
) => {
    if (provider.name === "cloudflare") {
        if (!provider.accountId) {
            throw new Error(
                "Missing CLOUDFLARE_ACCOUNT_ID. Set it before a review is required.",
            );
        }
        if (!provider.apiToken) {
            throw new Error(
                "Missing CLOUDFLARE_API_TOKEN. Set it before a review is required.",
            );
        }
        return {
            ...provider,
            accountId: provider.accountId,
            apiToken: provider.apiToken,
        };
    }
    if (!provider.apiKey) {
        throw new Error(
            `Missing ${provider.apiKeyEnvironmentVariable}. Set it in the environment before a review is required.`,
        );
    }
    return { ...provider, apiKey: provider.apiKey };
};
