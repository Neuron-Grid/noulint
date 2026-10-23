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
} from "@/src/config/model.ts";
import {
    resolveCustomProviderCredentials,
    type UserConfiguration,
} from "@/src/config/user-config.ts";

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

const apiConfigResolvers: Record<
    Exclude<ReviewProvider["name"], "custom">,
    ApiConfigResolver
> = {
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

const configuredCustomConnection = (
    configuration: UserConfiguration,
    environment: NodeJS.ProcessEnv,
) => {
    if (
        environment["NOULINT_API_URL"] !== undefined ||
        environment["NOULINT_API_KEY"] !== undefined
    ) {
        throw new Error(
            "Custom providers cannot be combined with NOULINT_API_URL or NOULINT_API_KEY.",
        );
    }
    const definition =
        configuration.model_providers[configuration.model_provider];
    if (definition === undefined)
        throw new Error("Selected custom provider is not defined.");
    return {
        provider: {
            name: "custom",
            id: configuration.model_provider,
            model: configuration.model,
            definition,
            credentials: () =>
                resolveCustomProviderCredentials(definition, environment),
        },
    } satisfies ReviewConnectionOptions;
};

/** Resolves explicit user selection, rejecting conflicting environment selectors before HTTP. */
export const resolveUserApiConfig = (
    configuration: UserConfiguration | undefined,
    environment: NodeJS.ProcessEnv,
) => {
    if (configuration === undefined) return resolveApiConfig(environment);
    const provider = configuration.model_provider;
    const environmentProvider = environment["NOULINT_PROVIDER"];
    if (environmentProvider !== undefined && environmentProvider !== provider) {
        throw new Error("NOULINT_PROVIDER conflicts with user configuration.");
    }
    switch (provider) {
        case "typesafe":
            return resolveTypesafeApiConfig(environment);
        case "cloudflare": {
            const environmentModel = environment["NOULINT_CLOUDFLARE_MODEL"];
            if (
                environmentModel !== undefined &&
                environmentModel !== configuration.model
            ) {
                throw new Error(
                    "NOULINT_CLOUDFLARE_MODEL conflicts with user configuration.",
                );
            }
            return resolveCloudflareApiConfig({
                NOULINT_API_URL: environment["NOULINT_API_URL"],
                NOULINT_API_KEY: environment["NOULINT_API_KEY"],
                CLOUDFLARE_ACCOUNT_ID: environment["CLOUDFLARE_ACCOUNT_ID"],
                CLOUDFLARE_API_TOKEN: environment["CLOUDFLARE_API_TOKEN"],
                NOULINT_CLOUDFLARE_MODEL: configuration.model,
            });
        }
        default:
            return configuredCustomConnection(configuration, environment);
    }
};
