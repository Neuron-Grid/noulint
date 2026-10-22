import type { SystemOneJsonValue } from "@/src/audit/system-one/model.ts";

/** A plain JSON snapshot or the first reason the value is not JSON. */
type JsonCheck =
    | { ok: true; value: SystemOneJsonValue }
    | { ok: false; reason: string };
type SerializedJsonCheck =
    | { ok: true; value: string }
    | { ok: false; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
    isRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
        Object.getPrototypeOf(value) === null);

const notJson = (reason: string): JsonCheck => ({ ok: false, reason });

/** An own enumerable data property copied and checked without reading it. */
const dataPropertySnapshot = (
    owner: object,
    key: string,
    ancestors: readonly object[],
    invalidProperty: string,
): JsonCheck => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    return descriptor === undefined ||
        !("value" in descriptor) ||
        !descriptor.enumerable
        ? notJson(invalidProperty)
        : jsonSnapshot(descriptor.value, ancestors);
};

const arraySnapshot = (entry: unknown[], ancestors: readonly object[]) => {
    if (Object.getPrototypeOf(entry) !== Array.prototype)
        return notJson("Invalid JSON array.");
    const keys = Reflect.ownKeys(entry);
    const length = Object.getOwnPropertyDescriptor(entry, "length")?.value;
    if (typeof length !== "number" || keys.length !== length + 1) {
        return notJson("Invalid JSON array.");
    }
    const values: SystemOneJsonValue[] = [];
    for (let index = 0; index < length; index += 1) {
        const item = dataPropertySnapshot(
            entry,
            String(index),
            ancestors,
            "Invalid JSON array item.",
        );
        if (!item.ok) return item;
        values.push(item.value);
    }
    return { ok: true as const, value: values };
};

const objectSnapshot = (entry: object, ancestors: readonly object[]) => {
    if (!isPlainRecord(entry)) return notJson("Invalid JSON object.");
    const keys = Reflect.ownKeys(entry);
    const stringKeys = keys.filter(
        (key): key is string => typeof key === "string",
    );
    if (stringKeys.length !== keys.length)
        return notJson("Invalid JSON object key.");
    return objectProperties(entry, stringKeys, ancestors);
};

/** Validates descriptors and values after symbol keys have been rejected. */
const objectProperties = (
    entry: object,
    keys: readonly string[],
    ancestors: readonly object[],
) => {
    const properties: Array<[string, SystemOneJsonValue]> = [];
    for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(entry, key);
        if (descriptor === undefined || !descriptor.enumerable)
            return notJson("Invalid JSON object key.");
        if (!("value" in descriptor))
            return notJson("Invalid JSON object property.");
        const property = jsonSnapshot(descriptor.value, ancestors);
        if (!property.ok) return property;
        properties.push([key, property.value]);
    }
    return { ok: true as const, value: Object.fromEntries(properties) };
};

/** Copies and validates each descriptor value in one traversal. */
const jsonSnapshot = (
    entry: unknown,
    ancestors: readonly object[],
): JsonCheck => {
    if (
        entry === null ||
        typeof entry === "string" ||
        typeof entry === "boolean"
    )
        return { ok: true, value: entry };
    if (typeof entry === "number")
        return Number.isFinite(entry)
            ? { ok: true, value: entry }
            : notJson("Invalid JSON number.");
    if (typeof entry !== "object") return notJson("Invalid JSON value.");
    if (ancestors.includes(entry)) return notJson("Cyclic JSON value.");
    const path = [...ancestors, entry];
    return Array.isArray(entry)
        ? arraySnapshot(entry, path)
        : objectSnapshot(entry, path);
};

/** Checks runtime input and captures the values used by later stages. */
const checkPlainJson = (value: unknown) => {
    try {
        return jsonSnapshot(value, []);
    } catch (error) {
        return notJson(
            error instanceof Error ? error.message : "Invalid JSON value.",
        );
    }
};

/** Serializes an already captured JSON value with object keys sorted. */
const sortedJson = (value: SystemOneJsonValue) =>
    JSON.stringify(value, (_key, entry: SystemOneJsonValue) =>
        isPlainRecord(entry)
            ? Object.fromEntries(
                  Object.keys(entry)
                      .sort()
                      .map((key) => [key, Reflect.get(entry, key)]),
              )
            : entry,
    );

/** Captures and serializes plain JSON with object keys sorted. */
const canonicalJson = (value: unknown): SerializedJsonCheck => {
    const checked = checkPlainJson(value);
    if (!checked.ok) return { ok: false, message: checked.reason };
    try {
        const serialized = sortedJson(checked.value);
        return typeof serialized === "string"
            ? { ok: true, value: serialized }
            : { ok: false, message: "Invalid JSON value." };
    } catch (error) {
        return {
            ok: false,
            message:
                error instanceof Error ? error.message : "Invalid JSON value.",
        };
    }
};

export type { JsonCheck };
export { canonicalJson, checkPlainJson, isPlainRecord, isRecord };
