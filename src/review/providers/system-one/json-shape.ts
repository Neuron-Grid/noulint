import type { SystemOneJsonValue } from "@/src/type/review/system-one.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const exactKeys = (
    value: unknown,
    keys: readonly string[],
): value is Record<string, unknown> =>
    isRecord(value) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        return (
            descriptor !== undefined &&
            "value" in descriptor &&
            descriptor.enumerable
        );
    });

/** True for an own, enumerable data property whose value is JSON. */
const isJsonProperty = (
    owner: object,
    key: string,
    ancestors: readonly object[],
): boolean => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    return (
        descriptor !== undefined &&
        "value" in descriptor &&
        descriptor.enumerable === true &&
        isJsonValueWithin(descriptor.value, ancestors)
    );
};

/** A plain dense array: only its indexes and `length` are own keys. */
const isJsonArray = (value: unknown[], ancestors: readonly object[]) =>
    Reflect.ownKeys(value).length === value.length + 1 &&
    Array.from(value.keys()).every((index) =>
        isJsonProperty(value, String(index), ancestors),
    );

/** A plain object without symbol or non-enumerable own keys. */
const isJsonObject = (value: object, ancestors: readonly object[]) => {
    const keys = Object.keys(value);
    return (
        Reflect.ownKeys(value).length === keys.length &&
        keys.every((key) => isJsonProperty(value, key, ancestors))
    );
};

/** JSON validity below `ancestors`; a value that contains itself is a cycle and not JSON. */
const isJsonValueWithin = (
    value: unknown,
    ancestors: readonly object[],
): value is SystemOneJsonValue => {
    if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean"
    )
        return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value !== "object" || ancestors.includes(value)) return false;
    const path = [...ancestors, value];
    return Array.isArray(value) &&
        Object.getPrototypeOf(value) === Array.prototype
        ? isJsonArray(value, path)
        : Object.getPrototypeOf(value) === Object.prototype &&
              isJsonObject(value, path);
};

const isJsonValue = (value: unknown): value is SystemOneJsonValue =>
    isJsonValueWithin(value, []);

const nonEmptyString = (value: unknown): value is string =>
    typeof value === "string" && value.trim().length > 0;
const safeCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const finiteProbability = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1;
const probabilitySumIsOne = (values: readonly number[]) =>
    Math.abs(values.reduce((sum, value) => sum + value, 0) - 1) <= 1e-6;

const jsonArraysEqual = (
    left: readonly SystemOneJsonValue[],
    right: readonly SystemOneJsonValue[],
) =>
    left.length === right.length &&
    Array.from(left.keys()).every((index) => {
        const leftValue = left[index];
        const rightValue = right[index];
        return (
            leftValue !== undefined &&
            rightValue !== undefined &&
            jsonValuesEqual(leftValue, rightValue)
        );
    });

const jsonObjectsEqual = (
    left: { readonly [key: string]: SystemOneJsonValue },
    right: { readonly [key: string]: SystemOneJsonValue },
) => {
    const leftKeys = Object.keys(left);
    return (
        leftKeys.length === Object.keys(right).length &&
        leftKeys.every((key) => {
            const leftValue = left[key];
            const rightValue = right[key];
            return (
                Object.hasOwn(right, key) &&
                leftValue !== undefined &&
                rightValue !== undefined &&
                jsonValuesEqual(leftValue, rightValue)
            );
        })
    );
};

const jsonValuesEqual = (
    left: SystemOneJsonValue,
    right: SystemOneJsonValue,
): boolean => {
    if (left === right) return true;
    if (
        left === null ||
        right === null ||
        typeof left !== "object" ||
        typeof right !== "object"
    )
        return false;
    if (Array.isArray(left) || Array.isArray(right))
        return (
            Array.isArray(left) &&
            Array.isArray(right) &&
            jsonArraysEqual(left, right)
        );
    return jsonObjectsEqual(left, right);
};

export {
    exactKeys,
    finiteProbability,
    isJsonValue,
    isRecord,
    jsonValuesEqual,
    nonEmptyString,
    probabilitySumIsOne,
    safeCount,
};
