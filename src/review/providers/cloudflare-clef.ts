import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import {
    createSystemOneAdapter,
    type SystemOneWireProtocol,
} from "@/src/review/providers/system-one/adapter.ts";
import { cloneAndFreezeSystemOneValue } from "@/src/review/providers/system-one/foundation.ts";
import type {
    ClefModel,
    CloudflareCredentials,
} from "@/src/type/api/config.ts";
import type { Fetch } from "@/src/type/review/request.ts";
import type { SystemOneProviderModelBinding } from "@/src/type/review/system-one.ts";
import {
    cloudflareUsageFrom,
    normalizeCloudflareEnvelope,
} from "./cloudflare-clef/response.ts";
import { SYSTEM_ONE_PROVIDER_DEFINITIONS } from "./system-one/catalog.ts";
import { captureGlobalFetch } from "./system-one/http.ts";

export {
    CLEF_DIAGNOSTIC_DEADLINE_MS,
    createClefProbe,
    createClefUsageDiagnostics,
} from "./cloudflare-clef/diagnostics.ts";

type CloudflareSystemOneOptions = CloudflareCredentials & {
    model: ClefModel;
    binding: SystemOneProviderModelBinding;
    fetch?: Fetch;
};

const CLEF_SCORE_ROUNDING_DECIMAL_PLACES = 3;

type CloudflareBinding = SystemOneProviderModelBinding & {
    catalogModel: string;
};

/** Requires a Cloudflare binding whose catalog model is the selected model. */
const cloudflareBindingFor = (
    binding: SystemOneProviderModelBinding,
    model: ClefModel,
): CloudflareBinding => {
    const { catalogModel } = binding;
    if (
        binding.providerId !== "cloudflare" ||
        binding.modelId !== model ||
        binding.requestModel !== model ||
        catalogModel === undefined
    ) {
        throw new Error(
            "Cloudflare catalog model does not match the selected System One binding.",
        );
    }
    return { ...binding, catalogModel };
};

/** The Cloudflare wire protocol: account endpoint, bearer token, and envelope decoding. */
const cloudflareProtocol = (
    accountId: string,
    apiToken: string,
    binding: CloudflareBinding,
): SystemOneWireProtocol => {
    const scoreRoundingDecimalPlaces =
        binding.modelId === "clef"
            ? CLEF_SCORE_ROUNDING_DECIMAL_PLACES
            : undefined;
    return {
        providerId: "cloudflare",
        providerName: "Cloudflare",
        url: SYSTEM_ONE_PROVIDER_DEFINITIONS.cloudflare.endpoint
            .replace("{account}", accountId)
            .replace("{catalogModel}", binding.catalogModel),
        bearerToken: apiToken,
        normalize: (payload, wireRequest, responseModel) =>
            normalizeCloudflareEnvelope(
                payload,
                wireRequest,
                responseModel,
                scoreRoundingDecimalPlaces,
            ),
        usageFrom: cloudflareUsageFrom,
        inputLimitMessage: (httpStatus) =>
            httpStatus === 413
                ? "Cloudflare rejected the request as over its input or body limit."
                : null,
    };
};

/** Creates a canonical, experimental-only Cloudflare provider without running calibration.
 * @param options Validated credentials, selected provider/model binding, and optional fetch transport.
 */
export const createCloudflareSystemOneProvider = (
    options: CloudflareSystemOneOptions,
) => {
    const resolved = requireProviderCredentials(
        resolveReviewProvider({
            provider: {
                name: "cloudflare",
                accountId: options.accountId,
                apiToken: options.apiToken,
                model: options.model,
            },
        }),
    );
    if (resolved.name !== "cloudflare")
        throw new Error("Invalid Cloudflare configuration.");
    const binding = cloudflareBindingFor(
        cloneAndFreezeSystemOneValue(options.binding),
        resolved.model,
    );
    return createSystemOneAdapter({
        binding,
        protocol: cloudflareProtocol(
            resolved.accountId,
            resolved.apiToken,
            binding,
        ),
        fetch: options.fetch ?? captureGlobalFetch(),
    });
};
