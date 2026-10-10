import { createHash } from "node:crypto";

export const compareStrings = (left: string, right: string) =>
    left < right ? -1 : left > right ? 1 : 0;

export const canonicalJson = (value: unknown): string => {
    if (value === null || typeof value !== "object") {
        const serialized = JSON.stringify(value);
        if (serialized === undefined) {
            return "null";
        }
        return serialized;
    }

    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(",")}]`;
    }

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

export const deepFreeze = <T>(value: T) => {
    if (
        value !== null &&
        typeof value === "object" &&
        !Object.isFrozen(value)
    ) {
        Object.freeze(value);
        for (const child of Object.values(value)) {
            deepFreeze(child);
        }
    }
    return value;
};
