import type { TypeSafeClientOptions } from "@/src/adapters/providers/options.ts";
import {
    createSystemOneAdapter,
    type SystemOneWireProtocol,
} from "@/src/adapters/providers/system-one/adapter.ts";
import { SYSTEM_ONE_PROVIDER_DEFINITIONS } from "@/src/adapters/providers/system-one/catalog.ts";
import {
    cloneAndFreezeSystemOneValue,
    normalizeSystemOneResponse,
    reportedUsageFrom,
} from "@/src/adapters/providers/system-one/core.ts";
import { captureGlobalFetch } from "@/src/adapters/providers/system-one/http.ts";
import { isTokenLimitPayload } from "@/src/adapters/providers/typesafe/input-limit.ts";
import type { SystemOneProviderModelBinding } from "@/src/audit/system-one/model.ts";
import { resolveApiUrl } from "@/src/config/api-config.ts";

export { createTypeSafeEvaluator } from "@/src/adapters/providers/typesafe/decision.ts";

export type TypeSafeSystemOneOptions = TypeSafeClientOptions & {
    binding: SystemOneProviderModelBinding;
    wait?: (delayMs: number) => Promise<void>;
};

/** The TypeSafe wire protocol: pinned endpoint path under the configured base URL. */
const typesafeProtocol = (
    apiUrl: string | undefined,
    apiKey: string,
): SystemOneWireProtocol => {
    const endpointPath = new URL(
        SYSTEM_ONE_PROVIDER_DEFINITIONS.typesafe.endpoint,
    ).pathname;
    return {
        providerId: "typesafe",
        providerName: "TypeSafe",
        url: `${resolveApiUrl(apiUrl)}${endpointPath}`,
        bearerToken: apiKey,
        normalize: normalizeSystemOneResponse,
        usageFrom: reportedUsageFrom,
        inputLimitMessage: (httpStatus, payload) =>
            isTokenLimitPayload(httpStatus, payload)
                ? "TypeSafe rejected the request as over its input limit."
                : null,
    };
};

/** Creates the canonical pinned Jev provider with bounded transport and retry accounting.
 * @param options TypeSafe API credentials, selected provider/model binding, optional endpoint, and optional fetch transport.
 */
export const createTypeSafeSystemOneProvider = (
    options: TypeSafeSystemOneOptions,
) => {
    const protocol = typesafeProtocol(options.apiUrl, options.apiKey);
    const binding = cloneAndFreezeSystemOneValue(options.binding);
    if (binding.providerId !== "typesafe" || binding.modelId !== "jev") {
        throw new Error(
            "TypeSafe adapter received an unsupported provider/model binding.",
        );
    }
    return createSystemOneAdapter({
        binding,
        protocol,
        fetch: options.fetch ?? captureGlobalFetch(),
        ...(options.wait === undefined ? {} : { wait: options.wait }),
    });
};
