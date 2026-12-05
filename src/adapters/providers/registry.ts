import { createCloudflareSystemOneProvider } from "@/src/adapters/providers/cloudflare-clef.ts";
import { createCustomSystemOneBinding } from "@/src/adapters/providers/custom/manifest.ts";
import { createCustomSystemOneProvider } from "@/src/adapters/providers/custom.ts";
import type { ReviewClientOptions } from "@/src/adapters/providers/options.ts";
import {
    getModelCapabilities,
    resolveSystemOneBinding,
    SYSTEM_ONE_MODEL_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_MODEL_BINDINGS,
} from "@/src/adapters/providers/system-one/catalog.ts";
import { createTypeSafeSystemOneProvider } from "@/src/adapters/providers/typesafe.ts";
import type {
    BuiltinSystemOneProviderId,
    ModelCapabilities,
    SystemOneModelDefinition,
    SystemOneModelId,
    SystemOneProviderId,
    SystemOneProviderModelBinding,
} from "@/src/audit/system-one/model.ts";
import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import type { SystemOneProvider } from "@/src/engine/ports/system-one.ts";

export {
    getModelCapabilities,
    resolveSystemOneBinding,
    SYSTEM_ONE_MODEL_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_MODEL_BINDINGS,
};

/** Resolves a registered System One model definition or rejects an unknown model.
 * @param modelId Canonical model identifier from the registry.
 */
export const resolveSystemOneModel = (modelId: string) => {
    const definition = Object.values(SYSTEM_ONE_MODEL_DEFINITIONS).find(
        (model) => model.modelId === modelId,
    );
    if (definition === undefined)
        throw new Error("Unsupported System One model.");
    return definition;
};

type CredentialedProvider = ReturnType<typeof requireProviderCredentials>;
type CredentialedProviderOf<Id extends BuiltinSystemOneProviderId> = Extract<
    CredentialedProvider,
    { name: Id }
>;

type ProviderRuntime = Pick<
    ReviewClientOptions,
    "fetch" | "waitForTypeSafeRetry"
>;

/** How one provider's credentialed options select a model and create its adapter. */
type ProviderAdapter<Id extends BuiltinSystemOneProviderId> = {
    modelId: (resolved: CredentialedProviderOf<Id>) => SystemOneModelId;
    create: (
        resolved: CredentialedProviderOf<Id>,
        binding: SystemOneProviderModelBinding,
        runtime: ProviderRuntime,
    ) => SystemOneProvider;
};

/** Registered adapters; adding a provider adds one entry here, not a selection branch. */
const PROVIDER_ADAPTERS: {
    [Id in BuiltinSystemOneProviderId]: ProviderAdapter<Id>;
} = {
    typesafe: {
        modelId: () => "jev",
        create: (resolved, binding, { fetch, waitForTypeSafeRetry }) =>
            createTypeSafeSystemOneProvider({
                apiKey: resolved.apiKey,
                apiUrl: resolved.apiUrl,
                binding,
                ...(fetch === undefined ? {} : { fetch }),
                ...(waitForTypeSafeRetry === undefined
                    ? {}
                    : { wait: waitForTypeSafeRetry }),
            }),
    },
    cloudflare: {
        modelId: (resolved) => resolved.model,
        create: (resolved, binding, { fetch }) =>
            createCloudflareSystemOneProvider({
                accountId: resolved.accountId,
                apiToken: resolved.apiToken,
                model: resolved.model,
                binding,
                ...(fetch === undefined ? {} : { fetch }),
            }),
    },
};

const selectionWith = <Id extends BuiltinSystemOneProviderId>(
    providerId: Id,
    resolved: CredentialedProviderOf<Id>,
    runtime: ProviderRuntime,
) => {
    const adapter: ProviderAdapter<Id> = PROVIDER_ADAPTERS[providerId];
    const modelId = adapter.modelId(resolved);
    const modelDefinition: SystemOneModelDefinition =
        resolveSystemOneModel(modelId);
    const binding = resolveSystemOneBinding(modelId, { providerId });
    const capabilities: ModelCapabilities = binding.capabilities;
    return {
        providerId: providerId satisfies SystemOneProviderId,
        modelId,
        modelDefinition,
        binding,
        capabilities,
        provider: adapter.create(resolved, binding, runtime),
    };
};

/** Resolves credentials, model identity, binding, capability profile, and adapter from review options.
 * @param options Existing review client credentials and optional fetch transport.
 */
export const resolveSystemOneSelection = (options: ReviewClientOptions) => {
    const resolved = requireProviderCredentials(resolveReviewProvider(options));
    if (resolved.name === "custom") {
        const binding = createCustomSystemOneBinding(resolved);
        const credentials = resolved.credentials();
        return {
            providerId: binding.providerId,
            modelId: binding.modelId,
            modelDefinition: {
                modelId: binding.modelId,
                modelFamily: binding.capabilities.modelFamily,
                modelVersion: binding.capabilities.modelVersion,
            },
            binding,
            capabilities: binding.capabilities,
            provider: createCustomSystemOneProvider({
                binding,
                baseUrl: resolved.definition.base_url,
                ...credentials,
                ...(options.fetch === undefined
                    ? {}
                    : { fetch: options.fetch }),
            }),
        };
    }
    return selectionWith(resolved.name, resolved, options);
};

/** Creates the canonical evaluator for the selected System One provider/model binding.
 * @param options Existing review client credentials and optional fetch transport.
 */
export const createSystemOneProvider = (options: ReviewClientOptions) =>
    resolveSystemOneSelection(options).provider;
