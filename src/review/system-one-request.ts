import { hash } from "@/src/review/audit/value.ts";
import type { DecisionInput } from "@/src/type/review/request.ts";
import type { SystemOneRequest } from "@/src/type/review/system-one.ts";

/** Hashes the exact JSON serialization of a review input for local request/evidence binding.
 * @param input The immutable decision input being sent for evaluation.
 */
export const decisionInputHash = (input: DecisionInput) => {
    const serialized = JSON.stringify(input);
    if (serialized === undefined)
        throw new Error("Review input could not be serialized.");
    return hash(serialized);
};

/** Binds an evaluation to its exact serialized request, source state, and questions. */
export const hashSystemOneRequest = (
    request: SystemOneRequest,
    modelId: string,
) => {
    const serialized = JSON.stringify(request);
    const state = JSON.stringify(request.state);
    const questions = JSON.stringify(request.questions);
    if (
        serialized === undefined ||
        state === undefined ||
        questions === undefined
    ) {
        throw new Error("System One request could not be serialized.");
    }
    return {
        request: hash(JSON.stringify({ modelId, request: serialized })),
        state: hash(state),
        questions: hash(JSON.stringify({ modelId, questions })),
    };
};
