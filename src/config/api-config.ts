import type {
    ApiKeyEnvironmentVariable,
    ResolvedReviewProvider,
    ReviewConnectionOptions,
    ReviewProvider,
} from "@/src/config/model.ts";

export type { ApiKeyEnvironmentVariable } from "@/src/config/model.ts";

export const DEFAULT_API_URL = "https://api.typesafe.ai";

const INVALID_API_URL_MESSAGE =
    "Invalid NOULINT_API_URL. Use an absolute HTTPS URL without credentials, query, or fragment.";

/** The text form must be a nonempty HTTPS URL without whitespace, controls, backslashes, query, or fragment. */
const hasValidUrlText = (apiUrl: string) =>
    apiUrl.length > 0 &&
    !/[\s\p{Cc}\\]/u.test(apiUrl) &&
    !/[?#]/u.test(apiUrl) &&
    /^https:\/\//iu.test(apiUrl);

/** The authority must be present, carry no user information, and not end in an empty port. */
const hasValidAuthority = (apiUrl: string) => {
    const authorityAndPath = apiUrl.slice(8);
    const pathStart = authorityAndPath.indexOf("/");
    const authority =
        pathStart === -1
            ? authorityAndPath
            : authorityAndPath.slice(0, pathStart);
    return (
        authority.length > 0 &&
        !authority.includes("@") &&
        !authority.endsWith(":")
    );
};

const parsedUrl = (apiUrl: string) => {
    try {
        return new URL(apiUrl);
    } catch {
        return undefined;
    }
};

export const resolveApiUrl = (apiUrl?: string) => {
    if (apiUrl === undefined) {
        return DEFAULT_API_URL;
    }
    if (!hasValidUrlText(apiUrl) || !hasValidAuthority(apiUrl)) {
        throw new Error(INVALID_API_URL_MESSAGE);
    }
    const url = parsedUrl(apiUrl);
    if (
        url === undefined ||
        url.protocol !== "https:" ||
        !url.hostname ||
        url.username ||
        url.password
    ) {
        throw new Error(INVALID_API_URL_MESSAGE);
    }
    return url.href.replace(/\/+$/u, "");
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

type ProviderName = ReviewProvider["name"];
type ProviderOf<Name extends ProviderName> = Extract<
    ReviewProvider,
    { name: Name }
>;
type ResolvedOf<Name extends ProviderName> = Extract<
    ResolvedReviewProvider,
    { name: Name }
>;

/** A resolved provider whose required credentials are present. */
type CredentialedReviewProvider =
    | (ResolvedOf<"typesafe"> & { apiKey: string })
    | (ResolvedOf<"cloudflare"> & { accountId: string; apiToken: string })
    | ResolvedOf<"custom">;

type CredentialedOf<Name extends ProviderName> = Extract<
    CredentialedReviewProvider,
    { name: Name }
>;

/**
 * How one provider's options are normalized and which credentials it needs.
 * Adding a provider adds one entry; the shared resolution flow is unchanged.
 */
type ProviderConfig<Name extends ProviderName> = {
    resolve: (
        provider: ProviderOf<Name>,
        apiKeyEnvironmentVariable: ApiKeyEnvironmentVariable | undefined,
    ) => ResolvedOf<Name>;
    requireCredentials: (resolved: ResolvedOf<Name>) => CredentialedOf<Name>;
};

const PROVIDER_CONFIGS: { [Name in ProviderName]: ProviderConfig<Name> } = {
    typesafe: {
        resolve: (provider, apiKeyEnvironmentVariable) => ({
            name: "typesafe",
            apiKey: provider.apiKey?.trim(),
            apiUrl: resolveApiUrl(provider.apiUrl),
            apiKeyEnvironmentVariable:
                apiKeyEnvironmentVariable ??
                (provider.apiUrl === undefined
                    ? "TYPESAFE_API_KEY"
                    : "NOULINT_API_KEY"),
        }),
        requireCredentials: (provider) => {
            if (!provider.apiKey) {
                throw new Error(
                    `Missing ${provider.apiKeyEnvironmentVariable}. Set it in the environment before a review is required.`,
                );
            }
            return { ...provider, apiKey: provider.apiKey };
        },
    },
    cloudflare: {
        resolve: (provider) => ({
            name: "cloudflare",
            accountId: resolveCloudflareAccountId(provider.accountId),
            apiToken: provider.apiToken?.trim(),
            model: resolveClefModel(provider.model),
        }),
        requireCredentials: (provider) => {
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
        },
    },
    custom: {
        resolve: (provider) => ({
            ...provider,
            definition: {
                ...provider.definition,
                base_url: resolveApiUrl(provider.definition.base_url),
            },
        }),
        requireCredentials: (provider) => {
            const resolved = provider.credentials();
            const credentials = {
                ...resolved,
                headers: Object.freeze({ ...resolved.headers }),
            };
            return { ...provider, credentials: () => credentials };
        },
    },
};

const isProviderName = (name: unknown): name is ProviderName =>
    typeof name === "string" && Object.hasOwn(PROVIDER_CONFIGS, name);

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

const resolveWith = <Name extends ProviderName>(
    name: Name,
    provider: ProviderOf<Name>,
    apiKeyEnvironmentVariable: ApiKeyEnvironmentVariable | undefined,
) => {
    const config: ProviderConfig<Name> = PROVIDER_CONFIGS[name];
    return config.resolve(provider, apiKeyEnvironmentVariable);
};

const requireWith = <Name extends ProviderName>(
    name: Name,
    provider: ResolvedOf<Name>,
) => {
    const config: ProviderConfig<Name> = PROVIDER_CONFIGS[name];
    return config.requireCredentials(provider);
};

/** Resolves explicit provider options without reading process environment or requiring credentials. */
export const resolveReviewProvider = (
    options: ReviewConnectionOptions,
): ResolvedReviewProvider => {
    const { provider, apiKeyEnvironmentVariable } = requestedProvider(options);
    if (!isProviderName(provider.name)) {
        throw new Error("Invalid review provider. Use typesafe or cloudflare.");
    }
    return resolveWith(provider.name, provider, apiKeyEnvironmentVariable);
};

/** Requires only the selected provider's credentials, immediately before a review is sent. */
export const requireProviderCredentials = (
    provider: ResolvedReviewProvider,
): CredentialedReviewProvider => requireWith(provider.name, provider);
