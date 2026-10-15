import { readBoundedBytes } from "../../src/review/providers/system-one/http.ts";
import type { SystemOneQuestionType } from "../../src/type/review/system-one.ts";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isSystemOneQuestionType = (
    value: unknown,
): value is SystemOneQuestionType =>
    value === "noul" || value === "choice" || value === "score";

const isFiniteNumber = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value);

const parseJsonText = (text: string): unknown => {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
};

const readRequestQuestions = (init?: RequestInit) => {
    if (typeof init?.body !== "string") return undefined;
    const requestBody = parseJsonText(init.body);
    if (!isRecord(requestBody) || !isRecord(requestBody["questions"]))
        return undefined;
    const entries = Object.entries(requestBody["questions"]);
    const questionTypes = entries.flatMap(([, question]) =>
        isRecord(question) && isSystemOneQuestionType(question["type"])
            ? [question["type"]]
            : [],
    );
    return questionTypes.length === entries.length
        ? { questionIds: entries.map(([id]) => id), questionTypes }
        : undefined;
};

const questionIndexForAnswer = (
    answerId: string,
    questionIndexes: ReadonlyMap<string, number>,
    questionCount: number,
) => {
    const directIndex = questionIndexes.get(answerId);
    if (directIndex !== undefined) return directIndex;
    const sequentialId = answerId.slice(1);
    const sequentialIndex = Number(sequentialId);
    if (
        !answerId.startsWith("q") ||
        sequentialId === "" ||
        String(sequentialIndex) !== sequentialId ||
        !Number.isSafeInteger(sequentialIndex) ||
        sequentialIndex < 0 ||
        sequentialIndex >= questionCount
    )
        return undefined;
    return sequentialIndex;
};

const isScoreIndexKey = (key: string) => {
    const scoreIndex = Number(key);
    return (
        Number.isSafeInteger(scoreIndex) &&
        scoreIndex >= 0 &&
        String(scoreIndex) === key
    );
};

/** The probability-weighted score over well-formed index keys, or null when it overflows. */
const observedWeightedScore = (probabilities: unknown) => {
    if (!isRecord(probabilities)) return null;
    const weighted = Object.entries(probabilities).reduce(
        (sum, [key, probability]) =>
            isFiniteNumber(probability) && isScoreIndexKey(key)
                ? sum + Number(key) * probability
                : sum,
        0,
    );
    return Number.isFinite(weighted) ? weighted : null;
};

const scoreForAnswer = (
    declaredType: SystemOneQuestionType,
    value: Record<string, unknown>,
) =>
    declaredType === "score" && isFiniteNumber(value["score"])
        ? value["score"]
        : undefined;

const legendKeyCountForAnswer = (
    declaredType: SystemOneQuestionType,
    value: Record<string, unknown>,
) =>
    declaredType === "score" && isRecord(value["legend"])
        ? Object.keys(value["legend"]).length
        : 0;

const probabilityValuesForAnswer = (
    declaredType: SystemOneQuestionType,
    value: Record<string, unknown>,
) => {
    if (declaredType === "noul")
        return isFiniteNumber(value["noul"]) ? [value["noul"]] : [];
    return isRecord(value["probabilities"])
        ? Object.values(value["probabilities"]).filter(isFiniteNumber)
        : [];
};

const diagnosticForAnswer = (
    questionIndex: number,
    declaredType: SystemOneQuestionType,
    value: Record<string, unknown>,
) => {
    const score = scoreForAnswer(declaredType, value);
    const legendKeyCount = legendKeyCountForAnswer(declaredType, value);
    const probabilityValues = probabilityValuesForAnswer(declaredType, value);
    const probabilitySumValue = probabilityValues.reduce(
        (sum, probability) => sum + probability,
        0,
    );
    const probabilitySum = Number.isFinite(probabilitySumValue)
        ? probabilitySumValue
        : null;
    const maximumProbability =
        probabilityValues.length === 0 ? null : Math.max(...probabilityValues);
    const weightedScore =
        declaredType === "score"
            ? observedWeightedScore(value["probabilities"])
            : null;
    const difference =
        score !== undefined &&
        weightedScore !== null &&
        Number.isFinite(score - weightedScore)
            ? score - weightedScore
            : null;
    return {
        questionIndex,
        declaredType,
        ...(score === undefined ? {} : { score }),
        probabilityCount: probabilityValues.length,
        probabilitySum,
        maximumProbability,
        weightedScore,
        difference,
        legendKeyCount,
    };
};

export const answerDiagnostics = (
    responseBody: unknown,
    init?: RequestInit,
) => {
    const requestQuestions = readRequestQuestions(init);
    const envelope =
        isRecord(responseBody) && isRecord(responseBody["result"])
            ? responseBody["result"]
            : responseBody;
    if (
        requestQuestions === undefined ||
        !isRecord(envelope) ||
        !isRecord(envelope["answers"])
    )
        return [];
    const questionIndexes = new Map(
        requestQuestions.questionIds.map((id, index) => [id, index]),
    );
    return Object.entries(envelope["answers"])
        .flatMap(([answerId, value]) => {
            const questionIndex = questionIndexForAnswer(
                answerId,
                questionIndexes,
                requestQuestions.questionIds.length,
            );
            if (questionIndex === undefined) return [];
            const declaredType = requestQuestions.questionTypes[questionIndex];
            if (
                !isSystemOneQuestionType(declaredType) ||
                !isRecord(value) ||
                value["type"] !== declaredType
            )
                return [];
            return [diagnosticForAnswer(questionIndex, declaredType, value)];
        })
        .toSorted((left, right) => left.questionIndex - right.questionIndex);
};

/** Reads a bounded JSON diagnostic body; oversized, unreadable, or non-JSON bodies yield undefined. */
export const readBoundedJson = async (
    response: { body: ReadableStream<Uint8Array> | null },
    maxBytes: number,
) => {
    const read = await readBoundedBytes(response.body, maxBytes);
    if (read.status !== "read") return undefined;
    try {
        return JSON.parse(new TextDecoder().decode(read.bytes)) as unknown;
    } catch {
        return undefined;
    }
};
