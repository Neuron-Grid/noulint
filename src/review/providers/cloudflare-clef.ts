import {
    requireProviderCredentials,
    resolveReviewProvider,
} from "@/src/config/api-config.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import { validateSystemOneRequest } from "@/src/review/providers/system-one/contract.ts";
import { exchangeSystemOneRequest } from "@/src/review/providers/system-one/exchange.ts";
import {
    cloneAndFreezeSystemOneValue,
    hashSystemOneRequest,
    SystemOneInputLimitError,
    SystemOneReadinessError,
} from "@/src/review/providers/system-one/foundation.ts";
import { waitForSystemOneRetry } from "@/src/review/providers/system-one/http.ts";
import type {
    ClefModel,
    CloudflareCredentials,
} from "@/src/type/api/config.ts";
import type { Fetch } from "@/src/type/review/request.ts";
import type {
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProvider,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";
import {
    cloudflareUsageFrom,
    normalizeCloudflareEnvelope,
} from "./cloudflare-clef/response.ts";
import { SYSTEM_ONE_PROVIDER_DEFINITIONS } from "./system-one/catalog.ts";

export {
    createClefProbe,
    createClefUsageDiagnostics,
} from "./cloudflare-clef/diagnostics.ts";

type CloudflareSystemOneOptions = CloudflareCredentials & {
    model: ClefModel;
    binding: SystemOneProviderModelBinding;
    fetch?: Fetch;
};

const CLEF_SCORE_ROUNDING_DECIMAL_PLACES = 3;

/** Creates a canonical, experimental-only Cloudflare provider without running calibration.
 * @param options Validated credentials, selected provider/model binding, and optional fetch transport.
 */
export const createCloudflareSystemOneProvider = (
    options: CloudflareSystemOneOptions,
) => {
    const binding = cloneAndFreezeSystemOneValue(options.binding);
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
    if (
        binding.providerId !== "cloudflare" ||
        binding.modelId !== resolved.model ||
        binding.requestModel !== resolved.model ||
        binding.catalogModel === undefined
    ) {
        throw new Error(
            "Cloudflare catalog model does not match the selected System One binding.",
        );
    }
    const requestedModel = binding.requestModel;
    const capabilities = binding.capabilities;
    const scoreRoundingDecimalPlaces =
        binding.modelId === "clef"
            ? CLEF_SCORE_ROUNDING_DECIMAL_PLACES
            : undefined;
    const url = SYSTEM_ONE_PROVIDER_DEFINITIONS.cloudflare.endpoint
        .replace("{account}", resolved.accountId)
        .replace("{catalogModel}", binding.catalogModel);
    const requestFetch: Fetch =
        options.fetch ?? ((input, init) => globalThis.fetch(input, init));

    const provider: SystemOneProvider = {
        providerId: "cloudflare",
        getCapabilities: async (modelId: SystemOneModelId) => {
            if (modelId !== binding.modelId) {
                throw new Error(
                    "Cloudflare does not provide the requested System One model.",
                );
            }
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
            if (
                capabilities.readiness.eligibility === "experimental-opt-in" &&
                stableContext.experimentalOptIn !== true
            ) {
                throw new SystemOneReadinessError(
                    "Cloudflare System One evaluation requires explicit experimental opt-in.",
                );
            }
            const budget = assessSystemOneRequestBudget(stableRequest, binding);
            if (!budget.admitted) {
                throw new SystemOneInputLimitError(
                    `Local request budget exceeded: ${budget.reasons.join(", ")}.`,
                    [],
                );
            }
            const questionEntries = Object.entries(stableRequest.questions);
            const wireQuestions =
                binding.questionIdStrategy === "sequential"
                    ? Object.fromEntries(
                          questionEntries.map(([, question], index) => [
                              `q${index}`,
                              question,
                          ]),
                      )
                    : stableRequest.questions;
            const wireRequest: SystemOneRequest = {
                state: stableRequest.state,
                questions: wireQuestions,
            };
            const hashes = hashSystemOneRequest(
                stableRequest,
                stableContext.modelId,
            );
            const exchange = await exchangeSystemOneRequest({
                providerName: "Cloudflare",
                url,
                bearerToken: resolved.apiToken,
                body: JSON.stringify({
                    model: binding.requestModel,
                    state: stableRequest.state,
                    questions: wireRequest.questions,
                }),
                usagePhase: stableContext.usagePhase ?? "evaluation",
                capabilities,
                fetch: requestFetch,
                wait: waitForSystemOneRetry,
                usageFrom: cloudflareUsageFrom,
                inputLimitMessage: (httpStatus) =>
                    httpStatus === 413
                        ? "Cloudflare rejected the request as over its input or body limit."
                        : null,
                accept: (payload) => {
                    const normalized = normalizeCloudflareEnvelope(
                        payload,
                        wireRequest,
                        binding.responseModel,
                        scoreRoundingDecimalPlaces,
                    );
                    const answerEntries = questionEntries.map(([id], index) => {
                        const wireId =
                            binding.questionIdStrategy === "sequential"
                                ? `q${index}`
                                : id;
                        const answer = normalized.answers[wireId];
                        if (answer === undefined)
                            throw new Error(
                                "Cloudflare answer mapping was incomplete.",
                            );
                        return [id, answer] as const;
                    });
                    return {
                        usage: normalized.usage,
                        value: {
                            reportedModel: normalized.reportedModel,
                            answers: Object.fromEntries(answerEntries),
                        },
                    };
                },
            });
            return {
                providerId: "cloudflare",
                modelId: stableContext.modelId,
                requestedModel,
                reportedModel: exchange.value.reportedModel,
                capabilityVersion: capabilities.capabilityVersion,
                questionIds: questionEntries.map(([id]) => id),
                answers: exchange.value.answers,
                usage: exchange.usage,
                hashes,
                context: stableContext,
            };
        },
    };
    return provider;
};
