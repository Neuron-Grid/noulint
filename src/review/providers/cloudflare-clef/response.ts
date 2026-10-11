import {
    normalizeSystemOneResponse,
    reportedUsageFrom,
} from "@/src/review/providers/system-one/contract.ts";
import type { SystemOneRequest } from "@/src/type/review/system-one.ts";

const isRecordValue = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactResponseKeys = (
    value: unknown,
    keys: readonly string[],
): value is Record<string, unknown> =>
    isRecordValue(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));

const normalizeCloudflareScoreRounding = (
    result: Record<string, unknown>,
    request: SystemOneRequest,
    decimalPlaces: number | undefined,
) => {
    if (decimalPlaces === undefined || !isRecordValue(result["answers"]))
        return result;

    const answers = { ...result["answers"] };
    const scale = 10 ** decimalPlaces;
    const maximumRoundingDifference = 0.5 / scale;
    let changed = false;

    for (const [id, question] of Object.entries(request.questions)) {
        if (question.type !== "score") continue;
        const answer = answers[id];
        if (
            !hasExactResponseKeys(answer, [
                "type",
                "score",
                "legend",
                "probabilities",
                "confidence",
            ]) ||
            answer["type"] !== "score"
        )
            continue;

        const keys = question.criteria.map((_criterion, index) =>
            String(index),
        );
        const probabilities = answer["probabilities"];
        if (!hasExactResponseKeys(probabilities, keys)) continue;
        const reportedScore = answer["score"];
        if (
            typeof reportedScore !== "number" ||
            !Number.isFinite(reportedScore) ||
            reportedScore < 0 ||
            reportedScore > question.criteria.length - 1
        )
            continue;

        let weightedScore = 0;
        let validDistribution = true;
        for (const key of keys) {
            const probability = probabilities[key];
            if (
                typeof probability !== "number" ||
                !Number.isFinite(probability) ||
                probability < 0 ||
                probability > 1
            ) {
                validDistribution = false;
                break;
            }
            weightedScore += Number(key) * probability;
        }
        if (!validDistribution || !Number.isFinite(weightedScore)) continue;

        const difference = Math.abs(reportedScore - weightedScore);
        const roundedWeightedScore = Math.round(weightedScore * scale) / scale;
        if (
            difference === 0 ||
            difference > maximumRoundingDifference ||
            reportedScore !== roundedWeightedScore
        )
            continue;

        answers[id] = { ...answer, score: weightedScore };
        changed = true;
    }

    return changed ? { ...result, answers } : result;
};

export const normalizeCloudflareEnvelope = (
    payload: unknown,
    request: SystemOneRequest,
    model: string,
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
