import type { Fetch } from "@/src/adapters/providers/options.ts";
import {
    exchangeSystemOneRequest,
    type SystemOneExchange,
} from "@/src/adapters/providers/system-one/exchange.ts";
import { waitForSystemOneRetry } from "@/src/adapters/providers/system-one/retry.ts";
import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import { validateSystemOneRequest } from "@/src/audit/system-one/contract.ts";
import {
    SystemOneInputLimitError,
    SystemOneReadinessError,
} from "@/src/audit/system-one/errors.ts";
import { cloneAndFreezeSystemOneValue } from "@/src/audit/system-one/foundation.ts";
import type {
    SystemOneAnswer,
    SystemOneEvaluationContext,
    SystemOneModelId,
    SystemOneProviderId,
    SystemOneProviderModelBinding,
    SystemOneRequest,
    SystemOneResponseModelRule,
    SystemOneResult,
    SystemOneUsageAttempt,
} from "@/src/audit/system-one/model.ts";
import {
    canonicalAnswersFor,
    type SystemOneWireRequest,
    wireBodyFor,
    wireRequestFor,
} from "@/src/audit/system-one/wire.ts";
import { hashSystemOneRequest } from "@/src/audit/system-one-request.ts";
import type { SystemOneProvider } from "@/src/engine/ports/system-one.ts";

/** A provider's normalized successful response; `normalize` keys answers by wire question IDs. */
type NormalizedResponse = {
    reportedModel: string;
    answers: Record<string, SystemOneAnswer>;
    usage: SystemOneUsageAttempt["usage"];
};

/**
 * The provider-specific part of a System One adapter: transport identity,
 * credential, and response decoding. Admission, wire IDs, retries, hashing,
 * and the canonical result are shared by every provider.
 */
export type SystemOneWireProtocol = {
    providerId: SystemOneProviderId;
    /** Provider name used in failure messages. */
    providerName: string;
    url: string;
    bearerToken?: string;
    headers?: Readonly<Record<string, string>>;
    /** Validates a successful payload against the wire request; throwing marks the response invalid. */
    normalize: (
        payload: unknown,
        wireRequest: SystemOneRequest,
        responseModel: SystemOneResponseModelRule,
    ) => NormalizedResponse;
    usageFrom: SystemOneExchange<unknown>["usageFrom"];
    inputLimitMessage: SystemOneExchange<unknown>["inputLimitMessage"];
};

export type SystemOneAdapterOptions = {
    binding: SystemOneProviderModelBinding;
    protocol: SystemOneWireProtocol;
    fetch: Fetch;
    wait?: (delayMs: number) => Promise<void>;
};

type AdmittedRequest = {
    request: SystemOneRequest;
    context: SystemOneEvaluationContext;
};

/**
 * Validates and snapshots one request, then applies readiness and the local
 * byte budget. Nothing is sent unless every check passes.
 */
const admitRequest = (
    request: SystemOneRequest,
    context: SystemOneEvaluationContext,
    binding: SystemOneProviderModelBinding,
    providerName: string,
): AdmittedRequest => {
    const { capabilities } = binding;
    validateSystemOneRequest(request, capabilities, context);
    const admitted = {
        request: cloneAndFreezeSystemOneValue(request),
        context: cloneAndFreezeSystemOneValue(context),
    };
    validateSystemOneRequest(admitted.request, capabilities, admitted.context);
    if (
        capabilities.readiness.eligibility === "experimental-opt-in" &&
        admitted.context.experimentalOptIn !== true
    ) {
        throw new SystemOneReadinessError(
            `${providerName} System One evaluation requires explicit experimental opt-in.`,
        );
    }
    const budget = assessSystemOneRequestBudget(admitted.request, binding);
    if (!budget.admitted) {
        throw new SystemOneInputLimitError(
            `Local request budget exceeded: ${budget.reasons.join(", ")}.`,
            [],
        );
    }
    return admitted;
};

/** Builds the shared exchange for one admitted wire request. */
const exchangeFor = (
    options: SystemOneAdapterOptions,
    wire: SystemOneWireRequest,
    usagePhase: SystemOneUsageAttempt["phase"],
): SystemOneExchange<NormalizedResponse> => {
    const { binding, protocol } = options;
    return {
        providerName: protocol.providerName,
        url: protocol.url,
        ...(protocol.bearerToken === undefined
            ? {}
            : { bearerToken: protocol.bearerToken }),
        ...(protocol.headers === undefined
            ? {}
            : { headers: protocol.headers }),
        body: wireBodyFor(binding, wire),
        usagePhase,
        capabilities: binding.capabilities,
        fetch: options.fetch,
        wait: options.wait ?? waitForSystemOneRetry,
        usageFrom: protocol.usageFrom,
        inputLimitMessage: protocol.inputLimitMessage,
        accept: (payload) => {
            const normalized = protocol.normalize(
                payload,
                wire.request,
                binding.responseModel,
            );
            const mapped = canonicalAnswersFor(
                wire,
                normalized.answers,
                protocol.providerName,
            );
            if (!mapped.ok) throw new Error(mapped.reason);
            return {
                usage: normalized.usage,
                value: {
                    ...normalized,
                    answers: mapped.answers,
                },
            };
        },
    };
};

/** Evaluates one canonical request through a provider's wire protocol. */
const evaluateThrough = async (
    options: SystemOneAdapterOptions,
    request: SystemOneRequest,
    context: SystemOneEvaluationContext,
    validateResult?: (result: SystemOneResult) => void,
): Promise<SystemOneResult> => {
    const { binding, protocol } = options;
    const admitted = admitRequest(
        request,
        context,
        binding,
        protocol.providerName,
    );
    const wire = wireRequestFor(admitted.request, binding.questionIdStrategy);
    const hashes = hashSystemOneRequest(
        admitted.request,
        admitted.context.modelId,
    );
    const resultFor = (
        value: NormalizedResponse,
        usage: readonly SystemOneUsageAttempt[],
    ): SystemOneResult => ({
        providerId: protocol.providerId,
        modelId: admitted.context.modelId,
        requestedModel: binding.requestModel,
        reportedModel: value.reportedModel,
        capabilityVersion: binding.capabilities.capabilityVersion,
        questionIds: wire.ids.map(({ canonical }) => canonical),
        answers: value.answers,
        usage,
        hashes,
        context: admitted.context,
    });
    const exchange = await exchangeSystemOneRequest({
        ...exchangeFor(
            options,
            wire,
            admitted.context.usagePhase ?? "evaluation",
        ),
        validate: (value, usage) => validateResult?.(resultFor(value, usage)),
    });
    return resultFor(exchange.value, exchange.usage);
};

/**
 * Creates a canonical System One provider from a frozen binding and one wire
 * protocol. Adding a provider supplies a protocol, not another evaluation flow.
 */
export const createSystemOneAdapter = (
    options: SystemOneAdapterOptions,
): SystemOneProvider => {
    const configured = Object.freeze({
        ...options,
        binding: cloneAndFreezeSystemOneValue(options.binding),
        protocol: Object.freeze({
            ...options.protocol,
            ...(options.protocol.headers === undefined
                ? {}
                : {
                      headers: cloneAndFreezeSystemOneValue(
                          options.protocol.headers,
                      ),
                  }),
        }),
    });
    const { binding, protocol } = configured;
    return {
        providerId: protocol.providerId,
        getCapabilities: async (modelId: SystemOneModelId) => {
            if (modelId !== binding.modelId)
                throw new Error(
                    `${protocol.providerName} does not provide the requested System One model.`,
                );
            return binding.capabilities;
        },
        evaluate: (request, context, validateResult) =>
            evaluateThrough(configured, request, context, validateResult),
    };
};
