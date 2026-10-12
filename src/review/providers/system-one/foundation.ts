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
