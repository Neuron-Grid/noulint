import { hash } from "@/src/audit/coverage/value.ts";
import type {
    SystemOneJsonValue,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";

/** Hashes the exact JSON serialization of a review input for local request/evidence binding.
 * @param input The validated JSON snapshot bound to the evaluation.
 */
export const decisionInputHash = (input: SystemOneJsonValue) => {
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
