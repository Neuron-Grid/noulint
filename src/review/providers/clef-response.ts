import { validateDecisionResponse } from "@/src/review/decision.ts";
import type { ClefModel } from "@/src/type/api/config.ts";
import type { ReviewResult } from "@/src/type/review/response.ts";
import type { ClefPreparedInput } from "./clef-input.ts";
import { hasExactKeys, isRecord } from "./clef-input.ts";
import { parseStrictJson } from "./strict-json.ts";

/**
 * Parses and validates an untrusted CLEF success response against the requested wire contract.
 * @param text Raw HTTP response body.
 * @param model Selected model whose exact name must be returned.
 * @param expectedIds Exact question IDs sent on the wire.
 */
export const parseClefResponse = (
    text: string,
    model: ClefModel,
    expectedIds: readonly string[],
) => {
    let envelope: unknown;
    try {
        envelope = parseStrictJson(text);
    } catch (error) {
        if (
            error instanceof Error &&
            error.message === "Duplicate JSON object key."
        ) {
            throw new Error(
                "Cloudflare returned duplicate JSON object keys. Raw response details are omitted.",
            );
        }
        throw new Error(
            "Cloudflare returned invalid JSON. Raw response details are omitted.",
        );
    }
    if (
        !hasExactKeys(envelope, ["success", "errors", "messages", "result"]) ||
        envelope["success"] !== true ||
        !Array.isArray(envelope["errors"]) ||
        envelope["errors"].length !== 0 ||
        !Array.isArray(envelope["messages"])
    ) {
        throw new Error(
            "Cloudflare returned an invalid success envelope. Raw response details are omitted.",
        );
    }

    const result = envelope["result"];
    if (!hasExactKeys(result, ["model", "answers", "usage"])) {
        throw new Error(
            "Cloudflare returned an invalid result schema. Raw response details are omitted.",
        );
    }
    if (result["model"] !== model) {
        throw new Error(
            "Cloudflare returned an invalid model. Raw response details are omitted.",
        );
    }
    if (!hasExactKeys(result["usage"], ["input_tokens", "output_tokens"])) {
        throw new Error(
            "Cloudflare returned invalid token usage. Raw response details are omitted.",
        );
    }
    const validated = validateDecisionResponse(result, expectedIds);
    const answers = result["answers"];
    if (!isRecord(answers))
        throw new Error(
            "Cloudflare returned an invalid answer schema. Raw response details are omitted.",
        );
    for (const id of expectedIds) {
        if (!hasExactKeys(answers[id], ["type", "noul"])) {
            throw new Error(
                "Cloudflare returned an invalid answer schema. Raw response details are omitted.",
            );
        }
    }
    if (validated.usage.input_tokens < 1) {
        throw new Error(
            "Cloudflare returned invalid token usage. Raw response details are omitted.",
        );
    }
    return validated;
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
