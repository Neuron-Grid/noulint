import { createHash } from "node:crypto";

import type { DecisionInput } from "@/src/type/review/request.ts";
import type {
    ReviewResult,
    ReviewUsageObservation,
} from "@/src/type/review/response.ts";

/** An operational failure retaining only sanitized usage, never request/response bodies. */
export class ProviderUsageError extends Error {
    readonly usage: readonly ReviewUsageObservation[];

    constructor(
        message: string,
        usage: readonly ReviewUsageObservation[] = [],
    ) {
        super(message);
        this.name = "ProviderUsageError";
        this.usage = usage;
    }
}

/** A provider rejected the input as too large; workflows may split without truncating. */
export class InputLimitError extends ProviderUsageError {
    constructor(
        usage: readonly ReviewUsageObservation[] = [],
        message = "Review input exceeds the provider token limit.",
    ) {
        super(message, usage);
        this.name = "InputLimitError";
    }
}

/** A request body was rejected as too large; this does not imply a token limit. */
export class RequestBodyLimitError extends ProviderUsageError {
    constructor(
        message = "Review request body exceeds the provider size limit.",
        usage: readonly ReviewUsageObservation[] = [],
    ) {
        super(message, usage);
        this.name = "RequestBodyLimitError";
    }
}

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

    const entries = expectedIds.map((id) => {
        const answer = answers[id];
        if (!isRecord(answer) || answer["type"] !== "noul") {
            throw new Error("Review response contains an invalid Noul answer.");
        }
        const probability = answer["noul"];
        if (
            typeof probability !== "number" ||
            !Number.isFinite(probability) ||
            probability < 0 ||
            probability > 1
        ) {
            throw new Error(
                "Review response contains an invalid Noul probability.",
            );
        }
        return [id, { noul: probability }] as const;
    });

    const model = response["model"];
    if (typeof model !== "string" || model.trim().length === 0) {
        throw new Error("Review response has an invalid model.");
    }
    const usage = response["usage"];
    if (!isRecord(usage)) {
        throw new Error("Review response has invalid token usage.");
    }
    const inputTokens = usage["input_tokens"];
    const outputTokens = usage["output_tokens"];
    if (
        typeof inputTokens !== "number" ||
        typeof outputTokens !== "number" ||
        !Number.isSafeInteger(inputTokens) ||
        !Number.isSafeInteger(outputTokens) ||
        inputTokens < 0 ||
        outputTokens < 0
    ) {
        throw new Error("Review response has invalid token usage.");
    }

    return {
        answers: Object.fromEntries(entries),
        model,
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    } satisfies ReviewResult;
};
