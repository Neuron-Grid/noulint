import type {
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

const resolveCloudflareApiConfig = (environment: NodeJS.ProcessEnv) => {
    if (
        environment["NOULINT_API_URL"] !== undefined ||
        environment["NOULINT_API_KEY"] !== undefined
    ) {
        throw new Error(
            "Cloudflare cannot be combined with NOULINT_API_URL or NOULINT_API_KEY.",
        );
    }
    const accountId = resolveCloudflareAccountId(
        environment["CLOUDFLARE_ACCOUNT_ID"],
    );
    const apiToken = environment["CLOUDFLARE_API_TOKEN"]?.trim();
    return {
        apiKey: undefined,
        provider: {
            name: "cloudflare" as const,
            ...(accountId === undefined ? {} : { accountId }),
            ...(apiToken === undefined ? {} : { apiToken }),
            model: resolveClefModel(environment["NOULINT_CLOUDFLARE_MODEL"]),
        } satisfies ReviewProvider,
    };
};

const resolveTypesafeApiConfig = (environment: NodeJS.ProcessEnv) => {
    const customApiUrl = environment["NOULINT_API_URL"];

    if (customApiUrl !== undefined) {
        return {
            apiKey: environment["NOULINT_API_KEY"]?.trim(),
            apiKeyEnvironmentVariable: "NOULINT_API_KEY" as const,
            apiUrl: resolveApiUrl(customApiUrl),
        };
    }

    if (environment["NOULINT_API_KEY"]?.trim()) {
        throw new Error(
            "Invalid API configuration. NOULINT_API_KEY requires NOULINT_API_URL.",
        );
    }

    return {
        apiKey: environment["TYPESAFE_API_KEY"]?.trim(),
        apiKeyEnvironmentVariable: "TYPESAFE_API_KEY" as const,
        apiUrl: DEFAULT_API_URL,
    };
};

const apiConfigResolvers: Record<
    ReviewProvider["name"],
    (environment: NodeJS.ProcessEnv) =>
        | {
              apiKey: undefined;
              apiKeyEnvironmentVariable?: never;
              apiUrl?: never;
              provider: ReviewProvider;
          }
        | {
              apiKey: string | undefined;
              apiKeyEnvironmentVariable: NonNullable<
                  ReviewConnectionOptions["apiKeyEnvironmentVariable"]
              >;
              apiUrl: string;
              provider?: never;
          }
> = {
    typesafe: resolveTypesafeApiConfig,
    cloudflare: resolveCloudflareApiConfig,
};

export const resolveApiConfig = (environment: NodeJS.ProcessEnv) => {
    const provider = environment["NOULINT_PROVIDER"] ?? "typesafe";
    if (provider !== "typesafe" && provider !== "cloudflare") {
        throw new Error(
            "Invalid NOULINT_PROVIDER. Use typesafe or cloudflare.",
        );
    }
    return apiConfigResolvers[provider](environment);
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

/** Resolves explicit provider options without reading process environment or requiring credentials. */
export const resolveReviewProvider = (options: ReviewConnectionOptions) => {
    const { provider, apiKey, apiUrl, apiKeyEnvironmentVariable } = options;
    if (provider !== undefined) {
        if (
            apiKey !== undefined ||
            apiUrl !== undefined ||
            apiKeyEnvironmentVariable !== undefined
        ) {
            throw new Error(
                "Do not combine provider options with legacy apiKey, apiUrl, or apiKeyEnvironmentVariable.",
            );
        }
        if (provider.name === "cloudflare") {
            return {
                name: "cloudflare",
                accountId: resolveCloudflareAccountId(provider.accountId),
                apiToken: provider.apiToken?.trim(),
                model: resolveClefModel(provider.model),
            } satisfies ResolvedReviewProvider;
        }
        if (provider.name !== "typesafe") {
            throw new Error(
                "Invalid review provider. Use typesafe or cloudflare.",
            );
        }
    }
    const selectedUrl = provider?.apiUrl ?? apiUrl;
    return {
        name: "typesafe",
        apiKey: (provider?.apiKey ?? apiKey)?.trim(),
        apiUrl: resolveApiUrl(selectedUrl),
        apiKeyEnvironmentVariable:
            apiKeyEnvironmentVariable ??
            (selectedUrl === undefined
                ? "TYPESAFE_API_KEY"
                : "NOULINT_API_KEY"),
    } satisfies ResolvedReviewProvider;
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
