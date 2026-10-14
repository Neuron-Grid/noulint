import { deepFreeze } from "@/src/review/immutable.ts";

/** Clones and recursively freezes a System One value so caller mutation cannot alter an evaluation snapshot.
 * @param value Binding, request, or context data to snapshot.
 */
export const cloneAndFreezeSystemOneValue = <T>(value: T) =>
    deepFreeze(structuredClone(value));

export { hashSystemOneRequest } from "@/src/review/system-one-request.ts";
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
