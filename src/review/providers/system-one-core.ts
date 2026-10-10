import { createHash } from "node:crypto";

import type {
    ModelCapabilities,
    SystemOneAnswer,
    SystemOneEvaluationContext,
    SystemOneJsonValue,
    SystemOneQuestion,
    SystemOneRequest,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const exactKeys = (
    value: unknown,
    keys: readonly string[],
): value is Record<string, unknown> =>
    isRecord(value) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        return (
            descriptor !== undefined &&
            "value" in descriptor &&
            descriptor.enumerable
        );
    });

const isJsonValue = (
    value: unknown,
    active = new WeakSet<object>(),
): value is SystemOneJsonValue => {
    if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean"
    )
        return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value !== "object" || active.has(value)) return false;
    active.add(value);
    let valid = false;
    if (
        Array.isArray(value) &&
        Object.getPrototypeOf(value) === Array.prototype
    ) {
        const ownKeys = Reflect.ownKeys(value);
        valid = ownKeys.length === value.length + 1;
        for (let index = 0; valid && index < value.length; index += 1) {
            const descriptor = Object.getOwnPropertyDescriptor(
                value,
                String(index),
            );
            valid =
                descriptor !== undefined &&
                "value" in descriptor &&
                descriptor.enumerable === true &&
                isJsonValue(descriptor.value, active);
        }
    } else if (Object.getPrototypeOf(value) === Object.prototype) {
        const keys = Object.keys(value);
        valid = Reflect.ownKeys(value).length === keys.length;
        for (const key of keys) {
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (
                descriptor === undefined ||
                !("value" in descriptor) ||
                descriptor.enumerable !== true ||
                !isJsonValue(descriptor.value, active)
            ) {
                valid = false;
                break;
            }
        }
    }
    active.delete(value);
    return valid;
};

const nonEmptyString = (value: unknown): value is string =>
    typeof value === "string" && value.trim().length > 0;
const safeCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const finiteProbability = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1;
const probabilitySumIsOne = (values: readonly number[]) =>
    Math.abs(values.reduce((sum, value) => sum + value, 0) - 1) <= 1e-6;

const jsonValuesEqual = (
    left: SystemOneJsonValue,
    right: SystemOneJsonValue,
) => {
    const pending: Array<[SystemOneJsonValue, SystemOneJsonValue]> = [
        [left, right],
    ];
    while (pending.length > 0) {
        const pair = pending.pop();
        if (pair === undefined) continue;
        const [currentLeft, currentRight] = pair;
        if (currentLeft === currentRight) continue;
        if (
            currentLeft === null ||
            currentRight === null ||
            typeof currentLeft !== "object" ||
            typeof currentRight !== "object"
        )
            return false;
        if (Array.isArray(currentLeft) || Array.isArray(currentRight)) {
            if (
                !Array.isArray(currentLeft) ||
                !Array.isArray(currentRight) ||
                currentLeft.length !== currentRight.length
            ) {
                return false;
            }
            for (let index = 0; index < currentLeft.length; index += 1) {
                const leftValue = currentLeft[index];
                const rightValue = currentRight[index];
                if (leftValue === undefined || rightValue === undefined)
                    return false;
                pending.push([leftValue, rightValue]);
            }
            continue;
        }
        const leftKeys = Object.keys(currentLeft);
        const rightKeys = Object.keys(currentRight);
        if (leftKeys.length !== rightKeys.length) return false;
        for (const key of leftKeys) {
            if (!Object.hasOwn(currentRight, key)) return false;
            const leftValue = currentLeft[key];
            const rightValue = currentRight[key];
            if (leftValue === undefined || rightValue === undefined)
                return false;
            pending.push([leftValue, rightValue]);
        }
    }
    return true;
};

/** Clones and recursively freezes a System One value so caller mutation cannot alter an evaluation snapshot.
 * @param value Binding, request, or context data to snapshot.
 */
export const cloneAndFreezeSystemOneValue = <T>(value: T) => {
    const clone = structuredClone(value);
    const freeze = (current: unknown, visited = new WeakSet<object>()) => {
        if (
            typeof current !== "object" ||
            current === null ||
            visited.has(current)
        )
            return;
        visited.add(current);
        for (const key of Reflect.ownKeys(current)) {
            const descriptor = Object.getOwnPropertyDescriptor(current, key);
            if (descriptor !== undefined && "value" in descriptor)
                freeze(descriptor.value, visited);
        }
        Object.freeze(current);
    };
    freeze(clone);
    return clone;
};

const hasExpectedIds = (
    value: unknown,
    ids: readonly string[],
): value is Record<string, unknown> =>
    isRecord(value) &&
    Reflect.ownKeys(value).length === ids.length &&
    ids.every((id) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, id);
        return (
            descriptor !== undefined &&
            "value" in descriptor &&
            descriptor.enumerable
        );
    });

const validateQuestion = (question: unknown) => {
    if (
        !isRecord(question) ||
        !nonEmptyString(question["type"]) ||
        !isJsonValue(question["instructions"])
    ) {
        return false;
    }
    const type = question["type"];
    if (
        typeof question["instructions"] === "string" &&
        !nonEmptyString(question["instructions"])
    )
        return false;
    if (type === "noul") {
        if (
            !exactKeys(
                question,
                Object.hasOwn(question, "criteria")
                    ? ["type", "instructions", "criteria"]
                    : ["type", "instructions"],
            )
        )
            return false;
        const criteria = question["criteria"];
        if (criteria === undefined) return true;
        if (!exactKeys(criteria, ["true", "false"])) return false;
        return (
            nonEmptyString(criteria["true"]) &&
            nonEmptyString(criteria["false"])
        );
    }
    if (type === "choice") {
        const criteria = question["criteria"];
        return (
            exactKeys(question, ["type", "instructions", "criteria"]) &&
            isRecord(criteria) &&
            Object.keys(criteria).length >= 2 &&
            Object.keys(criteria).length <= 255 &&
            Object.keys(criteria).every(nonEmptyString) &&
            Object.values(criteria).every((criterion) => isJsonValue(criterion))
        );
    }
    if (type === "score") {
        const criteria = question["criteria"];
        return (
            exactKeys(question, ["type", "instructions", "criteria"]) &&
            Array.isArray(criteria) &&
            criteria.length >= 2 &&
            criteria.length <= 10 &&
            criteria.every((criterion) => isJsonValue(criterion))
        );
    }
    return false;
};

/** Validates canonical input before any provider request is sent. */
export const validateSystemOneRequest = (
    request: SystemOneRequest,
    capabilities: ModelCapabilities,
    context: SystemOneEvaluationContext,
) => {
    if (!isRecord(request) || !exactKeys(request, ["state", "questions"])) {
        throw new Error("Invalid System One request shape.");
    }
    const stateIsSupported =
        typeof request.state === "string" ||
        (typeof request.state === "object" && request.state !== null);
    if (
        !stateIsSupported ||
        !isJsonValue(request.state) ||
        !isRecord(request.questions) ||
        Object.keys(request.questions).length === 0
    ) {
        throw new Error(
            "System One request requires JSON state and at least one question.",
        );
    }
    const entries = Object.entries(request.questions);
    if (
        capabilities.maxQuestions !== null &&
        entries.length > capabilities.maxQuestions
    ) {
        throw new Error("System One request exceeds the model question limit.");
    }
    if (
        entries.some(
            ([id, question]) =>
                !nonEmptyString(id) ||
                !validateQuestion(question) ||
                !capabilities.supportedQuestionTypes.includes(question.type),
        )
    ) {
        throw new Error(
            "System One request contains an invalid or unsupported question type.",
        );
    }
    if (
        !nonEmptyString(context.evaluationId) ||
        context.modelId !== capabilities.modelId
    ) {
        throw new Error(
            "System One evaluation context does not match the selected model.",
        );
    }
    if (context.audit !== undefined) {
        const audit: unknown = context.audit;
        if (
            !exactKeys(audit, [
                "planId",
                "snapshotHash",
                "ruleManifestHash",
                "scopeId",
                "contextPlanIds",
                "obligationIds",
            ])
        ) {
            throw new Error(
                "System One audit context is incomplete or duplicated.",
            );
        }
        const identityFields = [
            audit["planId"],
            audit["snapshotHash"],
            audit["ruleManifestHash"],
            audit["scopeId"],
        ];
        const contextPlanIds = audit["contextPlanIds"];
        const obligationIds = audit["obligationIds"];
        if (
            identityFields.some((value) => !nonEmptyString(value)) ||
            !Array.isArray(contextPlanIds) ||
            contextPlanIds.length === 0 ||
            contextPlanIds.some((id) => !nonEmptyString(id)) ||
            new Set(contextPlanIds).size !== contextPlanIds.length ||
            !Array.isArray(obligationIds) ||
            obligationIds.length === 0 ||
            obligationIds.some((id) => !nonEmptyString(id)) ||
            new Set(obligationIds).size !== obligationIds.length
        ) {
            throw new Error(
                "System One audit context is incomplete or duplicated.",
            );
        }
    }
    return request;
};

const probabilityMap = (value: unknown, expectedKeys: readonly string[]) => {
    if (!hasExpectedIds(value, expectedKeys)) return undefined;
    const entries: Array<[string, number]> = [];
    for (const key of expectedKeys) {
        const probability = value[key];
        if (!finiteProbability(probability)) return undefined;
        entries.push([key, probability]);
    }
    const probabilities = Object.fromEntries(entries);
    if (!probabilitySumIsOne(Object.values(probabilities))) return undefined;
    return probabilities;
};

const validateAnswer = (
    value: unknown,
    question: SystemOneQuestion,
): SystemOneAnswer | undefined => {
    if (!isRecord(value) || value["type"] !== question.type) return undefined;
    if (question.type === "noul") {
        if (
            !exactKeys(value, ["type", "noul"]) ||
            !finiteProbability(value["noul"])
        )
            return undefined;
        return { type: "noul", noul: value["noul"] };
    }
    if (question.type === "choice") {
        if (
            !exactKeys(value, ["type", "choice", "probabilities", "confidence"])
        )
            return undefined;
        const choice = value["choice"];
        const confidence = value["confidence"];
        if (!nonEmptyString(choice) || !finiteProbability(confidence))
            return undefined;
        const keys = Object.keys(question.criteria);
        const probabilities = probabilityMap(value["probabilities"], keys);
        if (
            probabilities === undefined ||
            !Object.hasOwn(probabilities, choice)
        )
            return undefined;
        const maximum = Math.max(...Object.values(probabilities));
        if (probabilities[choice] !== maximum) return undefined;
        return { type: "choice", choice, probabilities, confidence };
    }

    if (
        !exactKeys(value, [
            "type",
            "score",
            "legend",
            "probabilities",
            "confidence",
        ])
    )
        return undefined;
    const keys = question.criteria.map((_criterion, index) => String(index));
    const probabilities = probabilityMap(value["probabilities"], keys);
    const score = value["score"];
    const confidence = value["confidence"];
    const legendValue = value["legend"];
    if (
        probabilities === undefined ||
        !hasExpectedIds(legendValue, keys) ||
        typeof score !== "number" ||
        !Number.isFinite(score) ||
        score < 0 ||
        score > question.criteria.length - 1 ||
        !finiteProbability(confidence)
    )
        return undefined;
    const legendEntries: Array<[string, SystemOneJsonValue]> = [];
    let weightedScore = 0;
    for (const key of keys) {
        const entry = legendValue[key];
        const criterion = question.criteria[Number(key)];
        const probability = probabilities[key];
        if (
            !isJsonValue(entry) ||
            criterion === undefined ||
            !jsonValuesEqual(entry, criterion) ||
            probability === undefined
        )
            return undefined;
        legendEntries.push([key, entry]);
        weightedScore += Number(key) * probability;
    }
    if (Math.abs(score - weightedScore) > 1e-6) return undefined;
    return {
        type: "score",
        score,
        legend: Object.fromEntries(legendEntries),
        probabilities,
        confidence,
    };
};

/** Reads a provider-reported token count before full response validation for failure accounting. */
export const reportedUsageFrom = (value: unknown) => {
    if (!isRecord(value) || !isRecord(value["usage"])) return undefined;
    const usage = value["usage"];
    if (!safeCount(usage["input_tokens"]) || !safeCount(usage["output_tokens"]))
        return undefined;
    return {
        unit: "tokens" as const,
        input: usage["input_tokens"],
        output: usage["output_tokens"],
    };
};

/** Validates provider output and normalizes all supported System One answer types. */
export const normalizeSystemOneResponse = (
    value: unknown,
    request: SystemOneRequest,
    expectedModel: string,
) => {
    if (
        !isRecord(value) ||
        value["model"] !== expectedModel ||
        !nonEmptyString(value["model"])
    ) {
        throw new Error(
            "System One response model did not match the requested model.",
        );
    }
    const ids = Object.keys(request.questions);
    if (!hasExpectedIds(value["answers"], ids))
        throw new Error(
            "System One response question IDs did not match the request.",
        );
    const answerEntries: Array<[string, SystemOneAnswer]> = [];
    for (const id of ids) {
        const question = request.questions[id];
        if (question === undefined)
            throw new Error(
                "System One request question disappeared during validation.",
            );
        const answer = validateAnswer(value["answers"][id], question);
        if (answer === undefined)
            throw new Error(
                "System One response contains an invalid typed answer.",
            );
        answerEntries.push([id, answer]);
    }
    const usage = reportedUsageFrom(value);
    if (usage === undefined)
        throw new Error("System One response has invalid token usage.");
    return {
        reportedModel: value["model"],
        answers: Object.fromEntries(answerEntries),
        usage,
    };
};

const hash = (value: string) =>
    createHash("sha256").update(value, "utf8").digest("hex");

/** Binds an evaluation to its exact serialized request, source state, and questions. */
export const hashSystemOneRequest = (
    request: SystemOneRequest,
    modelId: string,
) => {
    const serialized = JSON.stringify(request);
    const state = JSON.stringify(request.state);
    const questions = JSON.stringify(request.questions);
    if (
        serialized === undefined ||
        state === undefined ||
        questions === undefined
    ) {
        throw new Error("System One request could not be serialized.");
    }
    return {
        request: hash(JSON.stringify({ modelId, request: serialized })),
        state: hash(state),
        questions: hash(JSON.stringify({ modelId, questions })),
    };
};

export class SystemOneProviderError extends Error {
    readonly usage: readonly SystemOneUsageAttempt[];

    constructor(message: string, usage: readonly SystemOneUsageAttempt[]) {
        super(message);
        this.name = "SystemOneProviderError";
        this.usage = usage;
    }
}

export class SystemOneInputLimitError extends SystemOneProviderError {
    constructor(message: string, usage: readonly SystemOneUsageAttempt[]) {
        super(message, usage);
        this.name = "SystemOneInputLimitError";
    }
}

export class SystemOneReadinessError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SystemOneReadinessError";
    }
}
