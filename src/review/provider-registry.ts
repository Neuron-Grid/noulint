import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import type { ReviewClientOptions } from "@/src/type/review/request.ts";
import type {
    ModelCapabilities,
    SystemOneModelDefinition,
    SystemOneModelId,
    SystemOneProvider,
    SystemOneProviderId,
} from "@/src/type/review/system-one.ts";
import { createCloudflareSystemOneProvider } from "./providers/cloudflare-clef.ts";
import {
    resolveSystemOneBinding,
    SYSTEM_ONE_MODEL_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_DEFINITIONS,
    SYSTEM_ONE_PROVIDER_MODEL_BINDINGS,
} from "./providers/system-one-catalog.ts";
import { createTypeSafeSystemOneProvider } from "./providers/typesafe.ts";

export {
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

/** Resolves credentials, model identity, binding, capability profile, and adapter from review options.
 * @param options Existing review client credentials and optional fetch transport.
 */
export const resolveSystemOneSelection = (options: ReviewClientOptions) => {
    const resolved = requireProviderCredentials(resolveReviewProvider(options));
    const providerId: SystemOneProviderId = resolved.name;
    const modelId: SystemOneModelId =
        resolved.name === "typesafe" ? "jev" : resolved.model;
    const modelDefinition: SystemOneModelDefinition =
        resolveSystemOneModel(modelId);
    const binding = resolveSystemOneBinding(modelId, { providerId });
    const capabilities: ModelCapabilities = binding.capabilities;

    const provider: SystemOneProvider =
        resolved.name === "typesafe"
            ? createTypeSafeSystemOneProvider({
                  apiKey: resolved.apiKey,
                  apiUrl: resolved.apiUrl,
                  binding,
                  ...(options.fetch === undefined
                      ? {}
                      : { fetch: options.fetch }),
              })
            : createCloudflareSystemOneProvider({
                  accountId: resolved.accountId,
                  apiToken: resolved.apiToken,
                  model: resolved.model,
                  binding,
                  ...(options.fetch === undefined
                      ? {}
                      : { fetch: options.fetch }),
              });

    return {
        providerId,
        modelId,
        modelDefinition,
        binding,
        capabilities,
        provider,
    };
};

/** Creates the canonical evaluator for the selected System One provider/model binding.
 * @param options Existing review client credentials and optional fetch transport.
 */
export const createSystemOneProvider = (options: ReviewClientOptions) =>
    resolveSystemOneSelection(options).provider;
