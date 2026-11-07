import type {
    ModelCapabilities,
    SystemOneCapability,
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";

import { wireBodyFor, wireRequestFor } from "@/src/audit/system-one/wire.ts";

export { summarizeSystemOneUsage } from "@/src/audit/system-one-usage.ts";

const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength;

type RequestBudgetBinding = Pick<
    SystemOneProviderModelBinding,
    "requestModel" | "questionIdStrategy"
> & {
    capabilities: Pick<
        ModelCapabilities,
        | "maxQuestions"
        | "supportedQuestionTypes"
        | "maxBodyBytes"
        | "maxInputBytes"
        | "contextWindowTokens"
        | "contextSafetyMarginTokens"
        | "maxStatePlusLongestQuestionTokens"
        | "stateQuestionSafetyMarginTokens"
    >;
};

/** Measures the exact wire input and body the binding would send; unserializable input is reported, not thrown. */
const measureSystemOneRequest = (
    request: SystemOneRequest,
    binding: Pick<
        SystemOneProviderModelBinding,
        "requestModel" | "questionIdStrategy"
    >,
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
        let longestQuestionBytes = 0;
        for (const question of Object.values(request.questions)) {
            const serialized = JSON.stringify(question);
            if (serialized === undefined)
                return { kind: "serialization-failure" as const };
            longestQuestionBytes = Math.max(
                longestQuestionBytes,
                utf8Bytes(serialized),
            );
        }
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

const requestBudgetReasons = (
    request: SystemOneRequest,
    capabilities: RequestBudgetBinding["capabilities"],
    inputByteLimit: number | null,
    measurement: Extract<
        ReturnType<typeof measureSystemOneRequest>,
        { kind: "measured" }
    >,
) => {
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
        [
            "input-byte-budget",
            inputByteLimit !== null && measurement.inputBytes > inputByteLimit,
        ],
        [
            "body-limit",
            capabilities.maxBodyBytes !== null &&
                measurement.requestBytes > capabilities.maxBodyBytes,
        ],
        [
            "state-plus-longest-question-budget",
            capabilities.maxStatePlusLongestQuestionTokens !== undefined &&
                capabilities.maxStatePlusLongestQuestionTokens !== null &&
                measurement.statePlusLongestQuestionBytes >
                    capabilities.maxStatePlusLongestQuestionTokens -
                        (capabilities.stateQuestionSafetyMarginTokens ?? 0),
        ],
    ] as const;
    return exceeded.flatMap(([reason, applies]) => (applies ? [reason] : []));
};

/** Estimates UTF-8 byte upper bounds for admission checks; it does not prove input coverage.
 * @param request Canonical request to assess.
 * @param binding Wire selectors and request-budget capability limits.
 */
export const assessSystemOneRequestBudget = (
    request: SystemOneRequest,
    binding: RequestBudgetBinding,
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
    const inputLimits = [
        capabilities.maxInputBytes,
        capabilities.contextWindowTokens === null
            ? null
            : capabilities.contextWindowTokens -
              capabilities.contextSafetyMarginTokens,
    ].filter((limit): limit is number => limit !== null);
    const inputByteLimit =
        inputLimits.length === 0 ? null : Math.min(...inputLimits);
    const reasons = requestBudgetReasons(
        request,
        capabilities,
        inputByteLimit,
        measurement,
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

const REQUIRED_CAPABILITIES = [
    "bounded-transport",
    "question-id-preservation",
    "strict-json-response",
    "typed-answers",
    "usage-accounting",
] satisfies readonly SystemOneCapability[];

type CapabilityCheckedPlan = {
    request: SystemOneRequest;
    missingSources: readonly string[];
    byteCoverage: { complete: boolean };
    binding: Pick<
        ModelCapabilities,
        "providerId" | "modelId" | "capabilityVersion"
    >;
};

/** The plan must name the selected binding, whose capabilities must describe that same binding. */
const bindingReasons = (
    contextPlan: CapabilityCheckedPlan,
    binding: SystemOneProviderModelBinding,
    experimentalOptIn: boolean,
) => [
    ...(binding.capabilities.readiness.eligibility === "experimental-opt-in" &&
    !experimentalOptIn
        ? ["experimental-provider-requires-opt-in"]
        : []),
    ...(contextPlan.binding.providerId !== binding.providerId ||
    contextPlan.binding.modelId !== binding.modelId ||
    contextPlan.binding.capabilityVersion !==
        binding.capabilities.capabilityVersion
        ? ["binding-mismatch"]
        : []),
    ...(binding.capabilities.providerId !== binding.providerId ||
    binding.capabilities.modelId !== binding.modelId
        ? ["capability-binding-mismatch"]
        : []),
];

/** The binding must declare every required capability, JSON text input, and each question type. */
const featureReasons = (
    request: SystemOneRequest,
    binding: SystemOneProviderModelBinding,
) => [
    ...REQUIRED_CAPABILITIES.filter(
        (capability) =>
            !binding.capabilities.requiredCapabilities.includes(capability),
    ).map((capability) => `missing-capability:${capability}`),
    ...(binding.capabilities.inputFormats.includes("json")
        ? []
        : ["unsupported-input-format"]),
    ...(binding.capabilities.modalities.includes("text")
        ? []
        : ["unsupported-modality"]),
    ...(Object.values(request.questions).some(
        (question) =>
            !binding.capabilities.supportedQuestionTypes.includes(
                question.type,
            ),
    )
        ? ["unsupported-question-type"]
        : []),
];

/** Every required source must be available and covered byte for byte. */
const sourceReasons = (contextPlan: CapabilityCheckedPlan) => [
    ...(contextPlan.missingSources.length > 0
        ? ["required-source-unavailable"]
        : []),
    ...(contextPlan.byteCoverage.complete
        ? []
        : ["incomplete-source-byte-coverage"]),
];

/** Checks whether this exact context can be sent through the explicitly selected binding. */
export const filterSystemOneCapability = (
    contextPlan: CapabilityCheckedPlan,
    binding: SystemOneProviderModelBinding,
    options: { experimentalOptIn?: boolean } = {},
) => {
    const budget = assessSystemOneRequestBudget(contextPlan.request, binding);
    const reasons = new Set([
        ...bindingReasons(
            contextPlan,
            binding,
            options.experimentalOptIn === true,
        ),
        ...featureReasons(contextPlan.request, binding),
        ...sourceReasons(contextPlan),
        ...budget.reasons,
    ]);
    return {
        admitted: reasons.size === 0,
        reasons: [...reasons].toSorted(),
        budget,
    };
};
