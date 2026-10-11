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
    ) {
        return [];
    }

    const questionIndexes = new Map(
        requestQuestions.questionIds.map((id, index) => [id, index]),
    );
    const diagnostics = [];
    for (const [answerId, value] of Object.entries(envelope["answers"])) {
        let questionIndex = questionIndexes.get(answerId);
        if (questionIndex === undefined) {
            const sequentialId = /^q(0|[1-9][0-9]*)$/u.exec(answerId)?.[1];
            const sequentialIndex =
                sequentialId === undefined ? undefined : Number(sequentialId);
            if (
                sequentialIndex === undefined ||
                !Number.isSafeInteger(sequentialIndex) ||
                sequentialIndex >= requestQuestions.questionIds.length
            )
                continue;
            questionIndex = sequentialIndex;
        }
        const declaredType = requestQuestions.questionTypes[questionIndex];
        if (
            !isSystemOneQuestionType(declaredType) ||
            !isRecord(value) ||
            value["type"] !== declaredType
        ) {
            continue;
        }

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
            probabilityValues.length === 0
                ? null
                : Math.max(...probabilityValues);
        let weightedScore: number | null = null;
        if (declaredType === "score" && isRecord(value["probabilities"])) {
            let weighted = 0;
            let validWeightedScore = true;
            for (const [key, probability] of Object.entries(
                value["probabilities"],
            )) {
                const scoreIndex = Number(key);
                if (
                    !isFiniteNumber(probability) ||
                    !Number.isSafeInteger(scoreIndex) ||
                    scoreIndex < 0 ||
                    String(scoreIndex) !== key
                )
                    continue;
                weighted += scoreIndex * probability;
                if (!Number.isFinite(weighted)) {
                    validWeightedScore = false;
                    break;
                }
            }
            if (validWeightedScore) weightedScore = weighted;
        }
        const difference =
            score !== undefined &&
            weightedScore !== null &&
            Number.isFinite(score - weightedScore)
                ? score - weightedScore
                : null;
        diagnostics.push({
            questionIndex,
            declaredType,
            ...(score === undefined ? {} : { score }),
            probabilityCount: probabilityValues.length,
            probabilitySum,
            maximumProbability,
            weightedScore,
            difference,
            legendKeyCount,
        });
    }
    return diagnostics.toSorted(
        (left, right) => left.questionIndex - right.questionIndex,
    );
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
