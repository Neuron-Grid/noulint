import { createHash } from "node:crypto";

import type { DecisionInput } from "@/src/type/review/request.ts";
import type { ReviewResult } from "@/src/type/review/response.ts";

export {
    InputLimitError,
    ProviderUsageError,
    RequestBodyLimitError,
} from "@/src/review/provider-errors.ts";

/** Hashes the exact JSON serialization of a review input for local request/evidence binding.
 * @param input The immutable decision input being sent for evaluation.
 */
export const decisionInputHash = (input: DecisionInput) => {
    const serialized = JSON.stringify(input);
    if (serialized === undefined)
        throw new Error("Review input could not be serialized.");
    return createHash("sha256").update(serialized, "utf8").digest("hex");
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isProbability = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1;

const isTokenCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The response record and its answers object, which must hold exactly the requested IDs. */
const exactAnswers = (response: unknown, expectedIds: readonly string[]) => {
    if (!isRecord(response) || !isRecord(response["answers"])) {
        throw new Error("Review response has no answer object.");
    }
    const answers = response["answers"];
    const hasExactAnswerIds =
        Object.keys(answers).length === expectedIds.length &&
        expectedIds.every((id) => Object.hasOwn(answers, id));
    if (!hasExactAnswerIds) {
        throw new Error("Review response answer IDs do not match the request.");
    }
    return { record: response, answers };
};

const noulProbability = (answer: unknown) => {
    if (!isRecord(answer) || answer["type"] !== "noul") {
        throw new Error("Review response contains an invalid Noul answer.");
    }
    const probability = answer["noul"];
    if (!isProbability(probability)) {
        throw new Error(
            "Review response contains an invalid Noul probability.",
        );
    }
    return probability;
};

const reportedModel = (response: Record<string, unknown>) => {
    const model = response["model"];
    if (typeof model !== "string" || model.trim().length === 0) {
        throw new Error("Review response has an invalid model.");
    }
    return model;
};

const reportedTokenUsage = (response: Record<string, unknown>) => {
    const usage = response["usage"];
    const inputTokens = isRecord(usage) ? usage["input_tokens"] : undefined;
    const outputTokens = isRecord(usage) ? usage["output_tokens"] : undefined;
    if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)) {
        throw new Error("Review response has invalid token usage.");
    }
    return { input_tokens: inputTokens, output_tokens: outputTokens };
};

/**
 * Validates an external Noul payload against all requested IDs.
 * Returns only internal review fields; missing answers or metadata throw an Error.
 * @param response Untrusted provider payload, after removing any HTTP envelope.
 * @param expectedIds IDs sent to the provider, before any internal ID restoration.
 */
export const validateDecisionResponse = (
    response: unknown,
    expectedIds: readonly string[],
) => {
    if (
        expectedIds.length === 0 ||
        new Set(expectedIds).size !== expectedIds.length
    ) {
        throw new Error("Review question IDs must be nonempty and unique.");
    }
    const { record, answers } = exactAnswers(response, expectedIds);
    const entries = expectedIds.map(
        (id) => [id, { noul: noulProbability(answers[id]) }] as const,
    );
    return {
        answers: Object.fromEntries(entries),
        model: reportedModel(record),
        usage: reportedTokenUsage(record),
    } satisfies ReviewResult;
};
