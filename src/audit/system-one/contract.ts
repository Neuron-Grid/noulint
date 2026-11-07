import {
    exactKeys,
    finiteProbability,
    isJsonValue,
    isRecord,
    jsonValuesEqual,
    nonEmptyString,
    probabilitySumIsOne,
    safeCount,
} from "@/src/audit/system-one/json-shape.ts";
import type {
    ModelCapabilities,
    SystemOneAnswer,
    SystemOneEvaluationContext,
    SystemOneQuestion,
    SystemOneRequest,
    SystemOneResponseModelRule,
} from "@/src/audit/system-one/model.ts";
import { acceptsReportedModel } from "@/src/audit/system-one-response-model.ts";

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

type QuestionOf<Type extends SystemOneQuestion["type"]> = Extract<
    SystemOneQuestion,
    { type: Type }
>;

const validNoulQuestion = (question: Record<string, unknown>) => {
    const keys = Object.hasOwn(question, "criteria")
        ? ["type", "instructions", "criteria"]
        : ["type", "instructions"];
    if (!exactKeys(question, keys)) return false;
    const criteria = question["criteria"];
    return (
        criteria === undefined ||
        (exactKeys(criteria, ["true", "false"]) &&
            nonEmptyString(criteria["true"]) &&
            nonEmptyString(criteria["false"]))
    );
};

const validChoiceQuestion = (question: Record<string, unknown>) => {
    const criteria = question["criteria"];
    return (
        exactKeys(question, ["type", "instructions", "criteria"]) &&
        isRecord(criteria) &&
        Object.keys(criteria).length >= 2 &&
        Object.keys(criteria).length <= 255 &&
        Object.keys(criteria).every(nonEmptyString) &&
        Object.values(criteria).every((criterion) => isJsonValue(criterion))
    );
};

const validScoreQuestion = (question: Record<string, unknown>) => {
    const criteria = question["criteria"];
    return (
        exactKeys(question, ["type", "instructions", "criteria"]) &&
        Array.isArray(criteria) &&
        criteria.length >= 2 &&
        criteria.length <= 10 &&
        criteria.every((criterion) => isJsonValue(criterion))
    );
};

/** Shape rules for each canonical question type. */
const QUESTION_SHAPES = {
    noul: validNoulQuestion,
    choice: validChoiceQuestion,
    score: validScoreQuestion,
} as const satisfies Record<
    SystemOneQuestion["type"],
    (question: Record<string, unknown>) => boolean
>;

const isQuestionType = (value: unknown): value is SystemOneQuestion["type"] =>
    typeof value === "string" && Object.hasOwn(QUESTION_SHAPES, value);

const validInstructions = (instructions: unknown) =>
    isJsonValue(instructions) &&
    (typeof instructions !== "string" || nonEmptyString(instructions));

const validateQuestion = (question: unknown) =>
    isRecord(question) &&
    nonEmptyString(question["type"]) &&
    validInstructions(question["instructions"]) &&
    isQuestionType(question["type"]) &&
    QUESTION_SHAPES[question["type"]](question);

const assertRequestShape = (request: unknown) => {
    if (!isRecord(request) || !exactKeys(request, ["state", "questions"])) {
        throw new Error("Invalid System One request shape.");
    }
    const state = request["state"];
    const stateIsSupported =
        typeof state === "string" ||
        (typeof state === "object" && state !== null);
    if (
        !stateIsSupported ||
        !isJsonValue(state) ||
        !isRecord(request["questions"]) ||
        Object.keys(request["questions"]).length === 0
    ) {
        throw new Error(
            "System One request requires JSON state and at least one question.",
        );
    }
};

const assertSupportedQuestions = (
    request: SystemOneRequest,
    capabilities: ModelCapabilities,
) => {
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
};

const AUDIT_IDENTITY_KEYS = [
    "planId",
    "snapshotHash",
    "ruleManifestHash",
    "scopeId",
    "contextPlanIds",
    "obligationIds",
] as const;

const uniqueNonEmptyIds = (value: unknown) =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => nonEmptyString(id)) &&
    new Set(value).size === value.length;

const validAuditIdentity = (audit: unknown) =>
    exactKeys(audit, AUDIT_IDENTITY_KEYS) &&
    [
        audit["planId"],
        audit["snapshotHash"],
        audit["ruleManifestHash"],
        audit["scopeId"],
    ].every((value) => nonEmptyString(value)) &&
    uniqueNonEmptyIds(audit["contextPlanIds"]) &&
    uniqueNonEmptyIds(audit["obligationIds"]);

const assertEvaluationContext = (
    context: SystemOneEvaluationContext,
    capabilities: ModelCapabilities,
) => {
    if (
        !nonEmptyString(context.evaluationId) ||
        context.modelId !== capabilities.modelId
    ) {
        throw new Error(
            "System One evaluation context does not match the selected model.",
        );
    }
    if (context.audit !== undefined && !validAuditIdentity(context.audit)) {
        throw new Error(
            "System One audit context is incomplete or duplicated.",
        );
    }
};

/** Validates canonical input before any provider request is sent. */
export const validateSystemOneRequest = (
    request: SystemOneRequest,
    capabilities: ModelCapabilities,
    context: SystemOneEvaluationContext,
) => {
    assertRequestShape(request);
    assertSupportedQuestions(request, capabilities);
    assertEvaluationContext(context, capabilities);
    return request;
};

/** One provider answer checked against its question; a rejection names the failed rule. */
type ParsedAnswer =
    | { valid: true; answer: SystemOneAnswer }
    | {
          valid: false;
          reason: "type" | "shape" | "probabilities" | "legend" | "score";
      };

const accepted = (answer: SystemOneAnswer): ParsedAnswer => ({
    valid: true,
    answer,
});

const rejected = (
    reason: Extract<ParsedAnswer, { valid: false }>["reason"],
): ParsedAnswer => ({ valid: false, reason });

const probabilityMap = (value: unknown, expectedKeys: readonly string[]) => {
    if (!hasExpectedIds(value, expectedKeys)) return { valid: false as const };
    const entries = expectedKeys.map((key) => [key, value[key]] as const);
    if (
        !entries.every((entry): entry is readonly [string, number] =>
            finiteProbability(entry[1]),
        )
    )
        return { valid: false as const };
    const probabilities = Object.fromEntries(entries);
    return probabilitySumIsOne(Object.values(probabilities))
        ? { valid: true as const, probabilities }
        : { valid: false as const };
};

const parseNoulAnswer = (value: Record<string, unknown>): ParsedAnswer =>
    exactKeys(value, ["type", "noul"]) && finiteProbability(value["noul"])
        ? accepted({ type: "noul", noul: value["noul"] })
        : rejected("shape");

const parseChoiceAnswer = (
    value: Record<string, unknown>,
    question: QuestionOf<"choice">,
): ParsedAnswer => {
    if (!exactKeys(value, ["type", "choice", "probabilities", "confidence"]))
        return rejected("shape");
    const choice = value["choice"];
    const confidence = value["confidence"];
    if (!nonEmptyString(choice) || !finiteProbability(confidence))
        return rejected("shape");
    const parsed = probabilityMap(
        value["probabilities"],
        Object.keys(question.criteria),
    );
    if (!parsed.valid) return rejected("probabilities");
    const { probabilities } = parsed;
    if (
        !Object.hasOwn(probabilities, choice) ||
        probabilities[choice] !== Math.max(...Object.values(probabilities))
    )
        return rejected("probabilities");
    return accepted({ type: "choice", choice, probabilities, confidence });
};

const SCORE_ANSWER_KEYS = [
    "type",
    "score",
    "legend",
    "probabilities",
    "confidence",
] as const;

const scoreInRange = (score: unknown, question: QuestionOf<"score">) =>
    typeof score === "number" &&
    Number.isFinite(score) &&
    score >= 0 &&
    score <= question.criteria.length - 1;

const parseScoreAnswer = (
    value: Record<string, unknown>,
    question: QuestionOf<"score">,
): ParsedAnswer => {
    if (!exactKeys(value, SCORE_ANSWER_KEYS)) return rejected("shape");
    const keys = question.criteria.map((_criterion, index) => String(index));
    const parsed = probabilityMap(value["probabilities"], keys);
    if (!parsed.valid) return rejected("shape");
    const { probabilities } = parsed;
    const score = value["score"];
    const confidence = value["confidence"];
    const legend = value["legend"];
    if (
        !hasExpectedIds(legend, keys) ||
        !scoreInRange(score, question) ||
        typeof score !== "number" ||
        !finiteProbability(confidence)
    )
        return rejected("shape");
    const legendEntries = keys.flatMap((key) => {
        const entry = legend[key];
        const criterion = question.criteria[Number(key)];
        return isJsonValue(entry) &&
            criterion !== undefined &&
            jsonValuesEqual(entry, criterion)
            ? [[key, entry] as const]
            : [];
    });
    if (legendEntries.length !== keys.length) return rejected("legend");
    const weightedScore = Object.entries(probabilities).reduce(
        (sum, [key, probability]) => sum + Number(key) * probability,
        0,
    );
    if (Math.abs(score - weightedScore) > 1e-6) return rejected("score");
    return accepted({
        type: "score",
        score,
        legend: Object.fromEntries(legendEntries),
        probabilities,
        confidence,
    });
};

const parseAnswer = (
    value: unknown,
    question: SystemOneQuestion,
): ParsedAnswer => {
    if (!isRecord(value) || value["type"] !== question.type)
        return rejected("type");
    switch (question.type) {
        case "noul":
            return parseNoulAnswer(value);
        case "choice":
            return parseChoiceAnswer(value, question);
        case "score":
            return parseScoreAnswer(value, question);
    }
};

const requireAnswer = (
    value: unknown,
    question: SystemOneQuestion | undefined,
) => {
    if (question === undefined)
        throw new Error(
            "System One request question disappeared during validation.",
        );
    const parsed = parseAnswer(value, question);
    if (!parsed.valid)
        throw new Error(
            "System One response contains an invalid typed answer.",
        );
    return parsed.answer;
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
    expectedModel: SystemOneResponseModelRule,
) => {
    if (
        !isRecord(value) ||
        !acceptsReportedModel(expectedModel, value["model"])
    ) {
        throw new Error(
            "System One response model did not match the requested model.",
        );
    }
    const ids = Object.keys(request.questions);
    const answers = value["answers"];
    if (!hasExpectedIds(answers, ids))
        throw new Error(
            "System One response question IDs did not match the request.",
        );
    const answerEntries = ids.map(
        (id) =>
            [id, requireAnswer(answers[id], request.questions[id])] as const,
    );
    const usage = reportedUsageFrom(value);
    if (usage === undefined)
        throw new Error("System One response has invalid token usage.");
    return {
        reportedModel: value["model"],
        answers: Object.fromEntries(answerEntries),
        usage,
    };
};
