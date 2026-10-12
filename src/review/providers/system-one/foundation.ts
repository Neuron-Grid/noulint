import { createHash } from "node:crypto";

import type { SystemOneRequest } from "@/src/type/review/system-one.ts";

/** Clones and recursively freezes a System One value so caller mutation cannot alter an evaluation snapshot.
 * @param value Binding, request, or context data to snapshot.
 */
export const cloneAndFreezeSystemOneValue = <T>(value: T) => {
    const clone = structuredClone(value);
    const freeze = (current: unknown, visited = new WeakSet<object>()) => {
        if (
            typeof current !== "object" ||
            current === null ||
            visited.has(current)
        )
            return;
        visited.add(current);
        for (const key of Reflect.ownKeys(current)) {
            const descriptor = Object.getOwnPropertyDescriptor(current, key);
            if (descriptor !== undefined && "value" in descriptor)
                freeze(descriptor.value, visited);
        }
        Object.freeze(current);
    };
    freeze(clone);
    return clone;
};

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

export {
    SystemOneInputLimitError,
    SystemOneProviderError,
    SystemOneReadinessError,
} from "./errors.ts";
export {
    exactKeys,
    finiteProbability,
    isJsonValue,
    isRecord,
    jsonValuesEqual,
    nonEmptyString,
    probabilitySumIsOne,
    safeCount,
} from "./json-shape.ts";
