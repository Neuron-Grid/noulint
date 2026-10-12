import { resolveApiUrl } from "@/src/config/api-config.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import {
    cloneAndFreezeSystemOneValue,
    hashSystemOneRequest,
    normalizeSystemOneResponse,
    reportedUsageFrom,
    SystemOneInputLimitError,
    validateSystemOneRequest,
} from "@/src/review/providers/system-one/core.ts";
import { exchangeSystemOneRequest } from "@/src/review/providers/system-one/exchange.ts";
import { waitForSystemOneRetry } from "@/src/review/providers/system-one/http.ts";
import type { TypeSafeClientOptions } from "@/src/type/review/request.ts";
import type {
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProvider,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";
import { SYSTEM_ONE_PROVIDER_DEFINITIONS } from "./system-one/catalog.ts";
import { isTokenLimitPayload } from "./typesafe/input-limit.ts";

export { createTypeSafeEvaluator } from "./typesafe/decision.ts";

export type TypeSafeSystemOneOptions = TypeSafeClientOptions & {
    binding: SystemOneProviderModelBinding;
};

/** Creates the canonical pinned Jev provider with bounded transport and retry accounting.
 * @param options TypeSafe API credentials, selected provider/model binding, optional endpoint, and optional fetch transport.
 */
export const createTypeSafeSystemOneProvider = (
    options: TypeSafeSystemOneOptions,
) => {
    const baseURL = resolveApiUrl(options.apiUrl);
    const providerEndpoint = new URL(
        SYSTEM_ONE_PROVIDER_DEFINITIONS.typesafe.endpoint,
    );
    const endpoint = `${baseURL}${providerEndpoint.pathname}`;
    const requestFetch =
        options.fetch ??
        ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
    const binding = cloneAndFreezeSystemOneValue(options.binding);
    if (binding.providerId !== "typesafe" || binding.modelId !== "jev") {
        throw new Error(
            "TypeSafe adapter received an unsupported provider/model binding.",
        );
    }
    const capabilities = binding.capabilities;
    const requestedModel = binding.requestModel;
    const provider: SystemOneProvider = {
        providerId: "typesafe",
        getCapabilities: async (modelId: SystemOneModelId) => {
            if (modelId !== binding.modelId)
                throw new Error(
                    "TypeSafe does not provide the requested System One model.",
                );
            return capabilities;
        },
        evaluate: async (
            request: SystemOneRequest,
            context: SystemOneEvaluationContext,
        ) => {
            validateSystemOneRequest(request, capabilities, context);
            const stableRequest = cloneAndFreezeSystemOneValue(request);
            const stableContext = cloneAndFreezeSystemOneValue(context);
            validateSystemOneRequest(
                stableRequest,
                capabilities,
                stableContext,
            );
            const budget = assessSystemOneRequestBudget(stableRequest, binding);
            if (!budget.admitted)
                throw new SystemOneInputLimitError(
                    `Local request budget exceeded: ${budget.reasons.join(", ")}.`,
                    [],
                );
            const hashes = hashSystemOneRequest(
                stableRequest,
                stableContext.modelId,
            );
            const exchange = await exchangeSystemOneRequest({
                providerName: "TypeSafe",
                url: endpoint,
                bearerToken: options.apiKey,
                body: JSON.stringify({
                    model: requestedModel,
                    state: stableRequest.state,
                    questions: stableRequest.questions,
                }),
                usagePhase: stableContext.usagePhase ?? "evaluation",
                capabilities,
                fetch: requestFetch,
                wait: waitForSystemOneRetry,
                usageFrom: reportedUsageFrom,
                inputLimitMessage: (httpStatus, payload) =>
                    isTokenLimitPayload(httpStatus, payload)
                        ? "TypeSafe rejected the request as over its input limit."
                        : null,
                accept: (payload) => {
                    const normalized = normalizeSystemOneResponse(
                        payload,
                        stableRequest,
                        binding.responseModel,
                    );
                    return { usage: normalized.usage, value: normalized };
                },
            });
            return {
                providerId: "typesafe",
                modelId: stableContext.modelId,
                requestedModel,
                reportedModel: exchange.value.reportedModel,
                capabilityVersion: capabilities.capabilityVersion,
                questionIds: Object.keys(stableRequest.questions),
                answers: exchange.value.answers,
                usage: exchange.usage,
                hashes,
                context: stableContext,
            };
        },
    };
    return provider;
};
