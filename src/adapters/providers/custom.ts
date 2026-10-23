import type { Fetch } from "@/src/adapters/providers/options.ts";
import {
    createSystemOneAdapter,
    type SystemOneWireProtocol,
} from "@/src/adapters/providers/system-one/adapter.ts";
import {
    normalizeSystemOneResponse,
    reportedUsageFrom,
} from "@/src/adapters/providers/system-one/core.ts";
import { captureGlobalFetch } from "@/src/adapters/providers/system-one/http.ts";
import type { SystemOneProviderModelBinding } from "@/src/audit/system-one/model.ts";
import { customSystemOneBindingFailure } from "@/src/audit/system-one/provider-definition.ts";
import { resolveApiUrl } from "@/src/config/api-config.ts";
import {
    validateCustomHeaders,
    validateCustomHeaderValue,
} from "@/src/config/user-config.ts";

export { createCustomSystemOneBinding } from "@/src/adapters/providers/custom/manifest.ts";

/** Creates a System One provider using the shared request, response, and retry contract. */
export const createCustomSystemOneProvider = (options: {
    binding: SystemOneProviderModelBinding;
    baseUrl: string;
    bearerToken?: string;
    headers: Readonly<Record<string, string>>;
    fetch?: Fetch;
}) => {
    const { binding } = options;
    const bindingFailure = customSystemOneBindingFailure(binding);
    if (bindingFailure !== null) throw new Error(bindingFailure);
    const baseUrl = resolveApiUrl(options.baseUrl);
    if (binding.definition?.baseUrl !== baseUrl)
        throw new Error(
            "Custom adapter URL does not match its binding evidence.",
        );
    const expectedHeaderNames = [
        ...binding.definition.headerNames.http,
        ...binding.definition.headerNames.environment,
    ].map((name) => name.toLowerCase());
    const headers = validateCustomHeaders(options.headers);
    if (
        Object.keys(headers).length !== expectedHeaderNames.length ||
        !expectedHeaderNames.every((name) => Object.hasOwn(headers, name))
    ) {
        throw new Error(
            "Custom adapter headers do not match binding evidence.",
        );
    }
    if (
        (binding.definition.envKey === undefined) !==
        (options.bearerToken === undefined)
    ) {
        throw new Error(
            "Custom adapter credential does not match binding evidence.",
        );
    }
    if (options.bearerToken !== undefined) {
        validateCustomHeaderValue(options.bearerToken);
    }
    const protocol: SystemOneWireProtocol = {
        providerId: binding.providerId,
        providerName: "Custom provider",
        url: `${baseUrl}/v1/systemone`,
        ...(options.bearerToken === undefined
            ? {}
            : { bearerToken: options.bearerToken }),
        headers,
        normalize: normalizeSystemOneResponse,
        usageFrom: reportedUsageFrom,
        inputLimitMessage: () => null,
    };
    return createSystemOneAdapter({
        binding,
        protocol,
        fetch: options.fetch ?? captureGlobalFetch(),
    });
};
