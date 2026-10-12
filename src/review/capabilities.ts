import type {
    SystemOneProviderId,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";

import { resolveSystemOneBinding } from "./providers/system-one/catalog.ts";
import { wireBodyFor, wireRequestFor } from "./providers/system-one/wire.ts";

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

const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength;

/** Measures the exact wire input and body the binding would send; unserializable input is reported, not thrown. */
const measureSystemOneRequest = (
    request: SystemOneRequest,
    binding: SystemOneProviderModelBinding,
) => {
    try {
        const wire = wireRequestFor(request, binding.questionIdStrategy);
        const requestInput = JSON.stringify(wire.request);
        const body = wireBodyFor(binding, wire);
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
        const longestQuestionBytes = Math.max(
            0,
            ...Object.values(request.questions).map((question) => {
                const serialized = JSON.stringify(question);
                return serialized === undefined ? 0 : utf8Bytes(serialized);
            }),
        );
        return {
            kind: "measured" as const,
            inputBytes: utf8Bytes(requestInput),
            requestBytes: utf8Bytes(body),
            statePlusLongestQuestionBytes:
                utf8Bytes(state) + longestQuestionBytes,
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
    const inputByteLimit = Math.min(
        capabilities.maxInputBytes,
        capabilities.contextWindowTokens -
            capabilities.contextSafetyMarginTokens,
    );
    const questions = Object.values(request.questions);
    const exceeded = [
        [
            "question-count",
            capabilities.maxQuestions !== null &&
                questions.length > capabilities.maxQuestions,
        ],
        [
            "unsupported-question-type",
            questions.some(
                (question) =>
                    !capabilities.supportedQuestionTypes.includes(
                        question.type,
                    ),
            ),
        ],
        ["input-byte-budget", inputBytes > inputByteLimit],
        ["body-limit", requestBytes > capabilities.maxBodyBytes],
        [
            "state-plus-longest-question-budget",
            capabilities.maxStatePlusLongestQuestionTokens !== undefined &&
                statePlusLongestQuestionBytes >
                    capabilities.maxStatePlusLongestQuestionTokens -
                        (capabilities.stateQuestionSafetyMarginTokens ?? 0),
        ],
    ] as const;
    const reasons = exceeded.flatMap(([reason, applies]) =>
        applies ? [reason] : [],
    );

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
