import type { SystemOneQuestionType } from "../../src/type/review/system-one.ts";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isSystemOneQuestionType = (
    value: unknown,
): value is SystemOneQuestionType =>
    value === "noul" || value === "choice" || value === "score";

const isFiniteNumber = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value);

const readRequestQuestions = (init?: RequestInit) => {
    if (typeof init?.body !== "string") return undefined;
    try {
        const requestBody: unknown = JSON.parse(init.body);
        if (!isRecord(requestBody) || !isRecord(requestBody["questions"]))
            return undefined;
        const questionIds = Object.keys(requestBody["questions"]);
        const questionTypes: SystemOneQuestionType[] = [];
        for (const questionId of questionIds) {
            const question = requestBody["questions"][questionId];
            if (
                !isRecord(question) ||
                !isSystemOneQuestionType(question["type"])
            )
                return undefined;
            questionTypes.push(question["type"]);
        }
        return { questionIds, questionTypes };
    } catch {
        return undefined;
    }
};

const questionIndexForAnswer = (
    answerId: string,
    questionIndexes: ReadonlyMap<string, number>,
    questionCount: number,
) => {
    const directIndex = questionIndexes.get(answerId);
    if (directIndex !== undefined) return directIndex;
    const sequentialId = /^q(0|[1-9][0-9]*)$/u.exec(answerId)?.[1];
    const sequentialIndex =
        sequentialId === undefined ? undefined : Number(sequentialId);
    if (
        sequentialIndex === undefined ||
        !Number.isSafeInteger(sequentialIndex) ||
        sequentialIndex >= questionCount
    )
        return undefined;
    return sequentialIndex;
};

const observedWeightedScore = (probabilities: unknown) => {
    if (!isRecord(probabilities)) return null;
    let weighted = 0;
    const entries = Object.entries(probabilities);
    for (const [key, probability] of entries) {
        const scoreIndex = Number(key);
        if (
            !isFiniteNumber(probability) ||
            !Number.isSafeInteger(scoreIndex) ||
            scoreIndex < 0 ||
            String(scoreIndex) !== key
        )
            continue;
        weighted += scoreIndex * probability;
        if (!Number.isFinite(weighted)) return null;
    }
    return weighted;
};

const diagnosticForAnswer = (
    questionIndex: number,
    declaredType: SystemOneQuestionType,
    value: Record<string, unknown>,
) => {
    const score =
        declaredType === "score" && isFiniteNumber(value["score"])
            ? value["score"]
            : undefined;
    const legendKeyCount =
        declaredType === "score" && isRecord(value["legend"])
            ? Object.keys(value["legend"]).length
            : 0;
    const probabilityValues =
        declaredType === "noul"
            ? isFiniteNumber(value["noul"])
                ? [value["noul"]]
                : []
            : isRecord(value["probabilities"])
              ? Object.values(value["probabilities"]).filter(isFiniteNumber)
              : [];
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

export const readBoundedJson = async (
    response: { body: ReadableStream<Uint8Array> | null },
    maxBytes: number,
) => {
    if (response.body === null) return undefined;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
                await reader.cancel();
                return undefined;
            }
            chunks.push(value);
        }
    } catch {
        return undefined;
    } finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    try {
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
        return undefined;
    }
};
