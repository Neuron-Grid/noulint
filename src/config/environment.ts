import {
    DEFAULT_API_URL,
    resolveApiUrl,
    resolveClefModel,
    resolveCloudflareAccountId,
} from "@/src/config/api-config.ts";
import type {
    ApiKeyEnvironmentVariable,
    ReviewConnectionOptions,
    ReviewProvider,
} from "@/src/type/api/config.ts";

/**
 * Resolves one provider's connection options from an explicit environment.
 * Every resolver returns the same `runReview` connection shape, so callers
 * forward the result unchanged without inspecting which provider produced it.
 */
type ApiConfigResolver = (
    environment: NodeJS.ProcessEnv,
) => ReviewConnectionOptions;

const resolveCloudflareApiConfig: ApiConfigResolver = (environment) => {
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
        provider: {
            name: "cloudflare",
            ...(accountId === undefined ? {} : { accountId }),
            ...(apiToken === undefined ? {} : { apiToken }),
            model: resolveClefModel(environment["NOULINT_CLOUDFLARE_MODEL"]),
        },
    };
};

const typesafeConnection = (
    apiKey: string | undefined,
    apiKeyEnvironmentVariable: ApiKeyEnvironmentVariable,
    apiUrl: string,
): ReviewConnectionOptions => ({
    ...(apiKey === undefined ? {} : { apiKey }),
    apiKeyEnvironmentVariable,
    apiUrl,
});

const resolveTypesafeApiConfig: ApiConfigResolver = (environment) => {
    const customApiUrl = environment["NOULINT_API_URL"];

    if (customApiUrl !== undefined) {
        return typesafeConnection(
            environment["NOULINT_API_KEY"]?.trim(),
            "NOULINT_API_KEY",
            resolveApiUrl(customApiUrl),
        );
    }

    if (environment["NOULINT_API_KEY"]?.trim()) {
        throw new Error(
            "Invalid API configuration. NOULINT_API_KEY requires NOULINT_API_URL.",
        );
    }

    return typesafeConnection(
        environment["TYPESAFE_API_KEY"]?.trim(),
        "TYPESAFE_API_KEY",
        DEFAULT_API_URL,
    );
};

const apiConfigResolvers: Record<ReviewProvider["name"], ApiConfigResolver> = {
    typesafe: resolveTypesafeApiConfig,
    cloudflare: resolveCloudflareApiConfig,
};

/** Selects a provider from `NOULINT_PROVIDER` (default `typesafe`) and resolves its connection options. */
export const resolveApiConfig = (environment: NodeJS.ProcessEnv) => {
    const provider = environment["NOULINT_PROVIDER"] ?? "typesafe";
    if (provider !== "typesafe" && provider !== "cloudflare") {
        throw new Error(
            "Invalid NOULINT_PROVIDER. Use typesafe or cloudflare.",
        );
    }
    return apiConfigResolvers[provider](environment);
};
