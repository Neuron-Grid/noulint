import type {
    SystemOneProviderId,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";

import { resolveSystemOneBinding } from "./providers/system-one/catalog.ts";

export { summarizeSystemOneUsage } from "./system-one-usage.ts";

/** Resolves capabilities for a model and, when needed, a specific provider binding.
 * @param modelId Canonical model identifier.
 * @param providerId Provider identifier when a model has more than one binding.
 */
export const getModelCapabilities = (
    modelId: string,
    providerId?: SystemOneProviderId,
) =>
    resolveSystemOneBinding(
        modelId,
        providerId === undefined ? {} : { providerId },
    ).capabilities;

const measureSystemOneRequest = (
    request: SystemOneRequest,
    binding: SystemOneProviderModelBinding,
) => {
    try {
        const entries = Object.entries(request.questions);
        const wireQuestions =
            binding.questionIdStrategy === "sequential"
                ? Object.fromEntries(
                      entries.map(([, question], index) => [
                          `q${index}`,
                          question,
                      ]),
                  )
                : request.questions;
        const requestInput = JSON.stringify({
            state: request.state,
            questions: wireQuestions,
        });
        const body = JSON.stringify({
            model: binding.requestModel,
            state: request.state,
            questions: wireQuestions,
        });
        const state =
            typeof request.state === "string"
                ? request.state
                : JSON.stringify(request.state);
        if (
            requestInput === undefined ||
            body === undefined ||
            state === undefined
        ) {
            return { kind: "serialization-failure" as const };
        }
        const encoder = new TextEncoder();
        const stateBytes = encoder.encode(state).byteLength;
        const longestQuestionBytes = Math.max(
            0,
            ...entries.map(([, question]) => {
                const serialized = JSON.stringify(question);
                return serialized === undefined
                    ? 0
                    : encoder.encode(serialized).byteLength;
            }),
        );
        return {
            kind: "measured" as const,
            inputBytes: encoder.encode(requestInput).byteLength,
            requestBytes: encoder.encode(body).byteLength,
            statePlusLongestQuestionBytes: stateBytes + longestQuestionBytes,
        };
    } catch {
        return { kind: "serialization-failure" as const };
    }
};

/** Estimates UTF-8 byte upper bounds for admission checks; it does not prove input coverage.
 * @param request Canonical request to assess.
 * @param binding Selected provider/model binding, including wire selectors and capability limits.
 */
export const assessSystemOneRequestBudget = (
    request: SystemOneRequest,
    binding: SystemOneProviderModelBinding,
) => {
    const capabilities = binding.capabilities;
    const measurement = measureSystemOneRequest(request, binding);
    if (measurement.kind === "serialization-failure") {
        return {
            admitted: false,
            requestBytes: 0,
            inputBytes: 0,
            statePlusLongestQuestionBytes: 0,
            maxInputBytes: capabilities.maxInputBytes,
            maxBodyBytes: capabilities.maxBodyBytes,
            reasons: ["serialization"],
        };
    }
    const { requestBytes, inputBytes, statePlusLongestQuestionBytes } =
        measurement;
    const reasons: string[] = [];
    const contextInputByteLimit =
        capabilities.contextWindowTokens -
        capabilities.contextSafetyMarginTokens;
    const inputByteLimit = Math.min(
        capabilities.maxInputBytes,
        contextInputByteLimit,
    );
    if (
        capabilities.maxQuestions !== null &&
        Object.keys(request.questions).length > capabilities.maxQuestions
    ) {
        reasons.push("question-count");
    }
    if (
        Object.values(request.questions).some(
            (question) =>
                !capabilities.supportedQuestionTypes.includes(question.type),
        )
    ) {
        reasons.push("unsupported-question-type");
    }
    if (inputBytes > inputByteLimit) reasons.push("input-byte-budget");
    if (requestBytes > capabilities.maxBodyBytes) reasons.push("body-limit");
    if (
        capabilities.maxStatePlusLongestQuestionTokens !== undefined &&
        statePlusLongestQuestionBytes >
            capabilities.maxStatePlusLongestQuestionTokens -
                (capabilities.stateQuestionSafetyMarginTokens ?? 0)
    ) {
        reasons.push("state-plus-longest-question-budget");
    }

    return {
        admitted: reasons.length === 0,
        requestBytes,
        inputBytes,
        statePlusLongestQuestionBytes,
        maxInputBytes: inputByteLimit,
        maxBodyBytes: capabilities.maxBodyBytes,
        reasons,
    };
};
