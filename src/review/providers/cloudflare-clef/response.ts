import {
    normalizeSystemOneResponse,
    reportedUsageFrom,
} from "@/src/review/providers/system-one/contract.ts";
import type {
    SystemOneRequest,
    SystemOneResponseModelRule,
} from "@/src/type/review/system-one.ts";

const isRecordValue = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactResponseKeys = (
    value: unknown,
    keys: readonly string[],
): value is Record<string, unknown> =>
    isRecordValue(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));

type ScoreQuestion = Extract<
    SystemOneRequest["questions"][string],
    { type: "score" }
>;

const SCORE_ANSWER_KEYS = [
    "type",
    "score",
    "legend",
    "probabilities",
    "confidence",
] as const;

const isProbabilityValue = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1;

type WeightedScore = { ok: true; score: number } | { ok: false };

/** The sum of criterion index × probability, in criterion order, when every probability is valid. */
const weightedScoreOf = (
    probabilities: Record<string, unknown>,
    keys: readonly string[],
): WeightedScore => {
    const values = keys.map((key) => probabilities[key]);
    if (!values.every(isProbabilityValue)) return { ok: false };
    const score = values.reduce(
        (total, probability, index) =>
            total + Number(keys[index]) * probability,
        0,
    );
    return Number.isFinite(score) ? { ok: true, score } : { ok: false };
};

/**
 * The answer's weighted score when its reported score is exactly that score
 * rounded to the scale: zero or one `[id, answer]` entry.
 */
const restoredScoreEntry = (
    id: string,
    answer: unknown,
    question: ScoreQuestion,
    scale: number,
): readonly (readonly [string, Record<string, unknown>])[] => {
    if (
        !hasExactResponseKeys(answer, SCORE_ANSWER_KEYS) ||
        answer["type"] !== "score"
    )
        return [];
    const keys = question.criteria.map((_criterion, index) => String(index));
    const probabilities = answer["probabilities"];
    if (!hasExactResponseKeys(probabilities, keys)) return [];
    const reportedScore = answer["score"];
    if (
        typeof reportedScore !== "number" ||
        !Number.isFinite(reportedScore) ||
        reportedScore < 0 ||
        reportedScore > question.criteria.length - 1
    )
        return [];
    const weighted = weightedScoreOf(probabilities, keys);
    if (!weighted.ok) return [];
    const difference = Math.abs(reportedScore - weighted.score);
    const roundedWeightedScore = Math.round(weighted.score * scale) / scale;
    return difference === 0 ||
        difference > 0.5 / scale ||
        reportedScore !== roundedWeightedScore
        ? []
        : [[id, { ...answer, score: weighted.score }]];
};

/**
 * Restores each score answer whose reported score is only the provider's
 * rounding of its own probability-weighted score; every other answer is unchanged.
 */
const normalizeCloudflareScoreRounding = (
    result: Record<string, unknown>,
    request: SystemOneRequest,
    decimalPlaces: number | undefined,
) => {
    const answers = result["answers"];
    if (decimalPlaces === undefined || !isRecordValue(answers)) return result;
    const scale = 10 ** decimalPlaces;
    const restored = Object.entries(request.questions).flatMap(
        ([id, question]) =>
            question.type === "score"
                ? restoredScoreEntry(id, answers[id], question, scale)
                : [],
    );
    return restored.length === 0
        ? result
        : {
              ...result,
              answers: { ...answers, ...Object.fromEntries(restored) },
          };
};

export const normalizeCloudflareEnvelope = (
    payload: unknown,
    request: SystemOneRequest,
    model: SystemOneResponseModelRule,
    scoreRoundingDecimalPlaces: number | undefined,
) => {
    if (
        !hasExactResponseKeys(payload, [
            "success",
            "errors",
            "messages",
            "result",
        ]) ||
        payload["success"] !== true ||
        !Array.isArray(payload["errors"]) ||
        payload["errors"].length !== 0 ||
        !Array.isArray(payload["messages"])
    ) {
        throw new Error("Cloudflare returned an invalid success envelope.");
    }
    const result = payload["result"];
    if (!hasExactResponseKeys(result, ["model", "answers", "usage"])) {
        throw new Error("Cloudflare returned an invalid result schema.");
    }
    const providerUsage = result["usage"];
    if (
        !hasExactResponseKeys(providerUsage, ["input_tokens", "output_tokens"])
    ) {
        throw new Error("Cloudflare returned invalid token usage.");
    }
    return normalizeSystemOneResponse(
        normalizeCloudflareScoreRounding(
            result,
            request,
            scoreRoundingDecimalPlaces,
        ),
        request,
        model,
    );
};

export const cloudflareUsageFrom = (payload: unknown) => {
    if (!isRecordValue(payload)) return undefined;
    return reportedUsageFrom(payload["result"]);
};
