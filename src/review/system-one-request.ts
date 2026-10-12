import { createHash } from "node:crypto";

import type { SystemOneRequest } from "@/src/type/review/system-one.ts";

const hash = (value: string) =>
    createHash("sha256").update(value, "utf8").digest("hex");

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
