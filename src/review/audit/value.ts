import { createHash } from "node:crypto";

export { deepFreeze } from "@/src/review/immutable.ts";

export const compareStrings = (left: string, right: string) =>
    left < right ? -1 : left > right ? 1 : 0;

/**
 * Serializes JSON with object keys in code-unit order, so equal values hash
 * equally. A value JSON cannot represent (such as `undefined`) serializes as
 * `null` wherever it occurs.
 */
export const canonicalJson = (value: unknown): string => {
    if (value === null || typeof value !== "object")
        return JSON.stringify(value) ?? "null";
    if (Array.isArray(value))
        return `[${Array.from(value, canonicalJson).join(",")}]`;
    const entries = Object.entries(value).sort(([left], [right]) =>
        compareStrings(left, right),
    );
    return `{${entries
        .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
        .join(",")}}`;
};

export const hash = (value: string) =>
    createHash("sha256").update(value, "utf8").digest("hex");

export const hashJson = (value: unknown) => hash(canonicalJson(value));
