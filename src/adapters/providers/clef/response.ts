import {
    type DecisionResponseParse,
    parseDecisionResponse,
} from "@/src/adapters/decision.ts";
import type { ClefPreparedInput } from "@/src/adapters/providers/clef/input.ts";
import { hasExactKeys, isRecord } from "@/src/adapters/providers/clef/input.ts";
import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import { parseStrictJson } from "@/src/audit/strict-json.ts";
import type { ClefModel } from "@/src/config/model.ts";

/** A CLEF success response parsed against its wire contract, or the first reason it is invalid. */
export type ClefResponseParse = DecisionResponseParse;

const OMITTED = "Raw response details are omitted.";

const rejected = (reason: string): ClefResponseParse => ({
    ok: false,
    reason: `Cloudflare returned ${reason}. ${OMITTED}`,
});

const isSuccessEnvelope = (
    envelope: unknown,
): envelope is Record<string, unknown> =>
    hasExactKeys(envelope, ["success", "errors", "messages", "result"]) &&
    envelope["success"] === true &&
    Array.isArray(envelope["errors"]) &&
    envelope["errors"].length === 0 &&
    Array.isArray(envelope["messages"]);

/** Every requested answer has exactly a type and a Noul probability. */
const hasExactNoulAnswers = (
    answers: unknown,
    expectedIds: readonly string[],
) =>
    isRecord(answers) &&
    expectedIds.every((id) => hasExactKeys(answers[id], ["type", "noul"]));

/**
 * Parses and validates an untrusted CLEF success response against the
 * requested wire contract. Checks run in order: strict JSON, the envelope, the
 * result schema, the model, the usage schema, the answers, their exact keys,
 * and nonzero input usage; the first failure is returned with a fixed reason.
 * @param text Raw HTTP response body.
 * @param model Selected model whose exact name must be returned.
 * @param expectedIds Exact question IDs sent on the wire.
 */
export const checkClefResponse = (
    text: string,
    model: ClefModel,
    expectedIds: readonly string[],
): ClefResponseParse => {
    const parsed = parseStrictJson(text);
    if (!parsed.ok)
        return rejected(
            parsed.reason === "duplicate-key"
                ? "duplicate JSON object keys"
                : "invalid JSON",
        );
    const envelope = parsed.value;
    if (!isSuccessEnvelope(envelope))
        return rejected("an invalid success envelope");
    const result = envelope["result"];
    if (!hasExactKeys(result, ["model", "answers", "usage"]))
        return rejected("an invalid result schema");
    if (result["model"] !== model) return rejected("an invalid model");
    if (!hasExactKeys(result["usage"], ["input_tokens", "output_tokens"]))
        return rejected("invalid token usage");
    const decision = parseDecisionResponse(result, expectedIds);
    if (!decision.ok) return decision;
    if (!hasExactNoulAnswers(result["answers"], expectedIds))
        return rejected("an invalid answer schema");
    if (decision.result.usage.input_tokens < 1)
        return rejected("invalid token usage");
    return decision;
};

/** Parses a CLEF success response as `checkClefResponse` does; an invalid response throws. */
export const parseClefResponse = (
    text: string,
    model: ClefModel,
    expectedIds: readonly string[],
) => {
    const parsed = checkClefResponse(text, model, expectedIds);
    if (!parsed.ok) throw new Error(parsed.reason);
    return parsed.result;
};

const restoreAnswers = (result: ReviewResult, prepared: ClefPreparedInput) =>
    Object.fromEntries(
        prepared.ids.map(({ internal, wire }) => {
            const answer = result.answers[wire];
            if (answer === undefined)
                throw new Error(
                    "Validated CLEF answer was not associated with its question.",
                );
            return [internal, answer];
        }),
    );

/**
 * Restores caller question IDs after validating a raw CLEF response.
 * @param result Strictly validated response using qN wire IDs.
 * @param prepared Prepared input containing the original IDs.
 */
export const restoreClefAnswers = (
    result: ReviewResult,
    prepared: ClefPreparedInput,
) => ({
    ...result,
    answers: restoreAnswers(result, prepared),
});

export { restoreAnswers };
