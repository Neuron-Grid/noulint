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

/** A validated part of a provider payload, or why the payload is invalid. */
type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

const accepted = <T>(value: T): Parsed<T> => ({ ok: true, value });
const invalid = (reason: string) => ({ ok: false as const, reason });

/** The response record and its answers object, which must hold exactly the requested IDs. */
const exactAnswers = (
    response: unknown,
    expectedIds: readonly string[],
): Parsed<{
    record: Record<string, unknown>;
    answers: Record<string, unknown>;
}> => {
    if (!isRecord(response) || !isRecord(response["answers"]))
        return invalid("Review response has no answer object.");
    const answers = response["answers"];
    const hasExactAnswerIds =
        Object.keys(answers).length === expectedIds.length &&
        expectedIds.every((id) => Object.hasOwn(answers, id));
    return hasExactAnswerIds
        ? accepted({ record: response, answers })
        : invalid("Review response answer IDs do not match the request.");
};

const noulProbability = (answer: unknown): Parsed<number> => {
    if (!isRecord(answer) || answer["type"] !== "noul")
        return invalid("Review response contains an invalid Noul answer.");
    const probability = answer["noul"];
    return isProbability(probability)
        ? accepted(probability)
        : invalid("Review response contains an invalid Noul probability.");
};

const reportedModel = (response: Record<string, unknown>): Parsed<string> => {
    const model = response["model"];
    return typeof model === "string" && model.trim().length > 0
        ? accepted(model)
        : invalid("Review response has an invalid model.");
};

const reportedTokenUsage = (
    response: Record<string, unknown>,
): Parsed<{ input_tokens: number; output_tokens: number }> => {
    const usage = response["usage"];
    const inputTokens = isRecord(usage) ? usage["input_tokens"] : undefined;
    const outputTokens = isRecord(usage) ? usage["output_tokens"] : undefined;
    return isTokenCount(inputTokens) && isTokenCount(outputTokens)
        ? accepted({ input_tokens: inputTokens, output_tokens: outputTokens })
        : invalid("Review response has invalid token usage.");
};

/** Each requested ID's probability in request order, or the first invalid answer. */
const probabilitiesFor = (
    answers: Record<string, unknown>,
    expectedIds: readonly string[],
): Parsed<readonly (readonly [string, number])[]> => {
    const parsed = expectedIds.map(
        (id) => [id, noulProbability(answers[id])] as const,
    );
    const failure = parsed.find(([, probability]) => !probability.ok)?.[1];
    return failure !== undefined && !failure.ok
        ? failure
        : accepted(
              parsed.flatMap(([id, probability]) =>
                  probability.ok ? [[id, probability.value] as const] : [],
              ),
          );
};

/** A provider payload parsed against the requested IDs, or the first reason it is invalid. */
export type DecisionResponseParse =
    | {
          ok: true;
          result: {
              answers: Record<string, { noul: number }>;
              model: string;
              usage: { input_tokens: number; output_tokens: number };
          };
      }
    | { ok: false; reason: string };

/**
 * Parses an external Noul payload against all requested IDs. Checks run in
 * order: the requested IDs, the exact answer IDs, each answer, the model, and
 * the token usage; the first failure is returned with a fixed reason.
 * @param response Untrusted provider payload, after removing any HTTP envelope.
 * @param expectedIds IDs sent to the provider, before any internal ID restoration.
 */
export const parseDecisionResponse = (
    response: unknown,
    expectedIds: readonly string[],
): DecisionResponseParse => {
    if (
        expectedIds.length === 0 ||
        new Set(expectedIds).size !== expectedIds.length
    )
        return invalid("Review question IDs must be nonempty and unique.");
    const exact = exactAnswers(response, expectedIds);
    if (!exact.ok) return exact;
    const probabilities = probabilitiesFor(exact.value.answers, expectedIds);
    if (!probabilities.ok) return probabilities;
    const model = reportedModel(exact.value.record);
    if (!model.ok) return model;
    const usage = reportedTokenUsage(exact.value.record);
    if (!usage.ok) return usage;
    return {
        ok: true,
        result: {
            answers: Object.fromEntries(
                probabilities.value.map(([id, noul]) => [id, { noul }]),
            ),
            model: model.value,
            usage: usage.value,
        } satisfies ReviewResult,
    };
};

/**
 * Validates an external Noul payload as `parseDecisionResponse` does and
 * returns only internal review fields; an invalid payload throws an Error.
 */
export const validateDecisionResponse = (
    response: unknown,
    expectedIds: readonly string[],
) => {
    const parsed = parseDecisionResponse(response, expectedIds);
    if (!parsed.ok) throw new Error(parsed.reason);
    return parsed.result;
};
