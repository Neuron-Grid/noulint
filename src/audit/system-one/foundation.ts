import { deepFreeze } from "@/src/audit/immutable.ts";

/** Clones and recursively freezes a System One value so caller mutation cannot alter an evaluation snapshot.
 * @param value Binding, request, or context data to snapshot.
 */
export const cloneAndFreezeSystemOneValue = <T>(value: T) =>
    deepFreeze(structuredClone(value));

export {
    SystemOneInputLimitError,
    SystemOneProviderError,
    SystemOneReadinessError,
} from "@/src/audit/system-one/errors.ts";
export {
    exactKeys,
    finiteProbability,
    isJsonValue,
    isRecord,
    jsonValuesEqual,
    nonEmptyString,
    probabilitySumIsOne,
    safeCount,
} from "@/src/audit/system-one/json-shape.ts";
export { hashSystemOneRequest } from "@/src/audit/system-one-request.ts";
