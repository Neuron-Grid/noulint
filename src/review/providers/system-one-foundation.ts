import { createHash } from "node:crypto";

import type {
    SystemOneJsonValue,
    SystemOneRequest,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";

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

const isJsonValue = (
    value: unknown,
    active = new WeakSet<object>(),
): value is SystemOneJsonValue => {
    if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean"
    )
        return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value !== "object" || active.has(value)) return false;
    active.add(value);
    let valid = false;
    if (
        Array.isArray(value) &&
        Object.getPrototypeOf(value) === Array.prototype
    ) {
        const ownKeys = Reflect.ownKeys(value);
        valid = ownKeys.length === value.length + 1;
        for (let index = 0; valid && index < value.length; index += 1) {
            const descriptor = Object.getOwnPropertyDescriptor(
                value,
                String(index),
            );
            valid =
                descriptor !== undefined &&
                "value" in descriptor &&
                descriptor.enumerable === true &&
                isJsonValue(descriptor.value, active);
        }
    } else if (Object.getPrototypeOf(value) === Object.prototype) {
        const keys = Object.keys(value);
        valid = Reflect.ownKeys(value).length === keys.length;
        for (const key of keys) {
            const descriptor = Object.getOwnPropertyDescriptor(value, key);
            if (
                descriptor === undefined ||
                !("value" in descriptor) ||
                descriptor.enumerable !== true ||
                !isJsonValue(descriptor.value, active)
            ) {
                valid = false;
                break;
            }
        }
    }
    active.delete(value);
    return valid;
};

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

const jsonValuesEqual = (
    left: SystemOneJsonValue,
    right: SystemOneJsonValue,
) => {
    const pending: Array<[SystemOneJsonValue, SystemOneJsonValue]> = [
        [left, right],
    ];
    while (pending.length > 0) {
        const pair = pending.pop();
        if (pair === undefined) continue;
        const [currentLeft, currentRight] = pair;
        if (currentLeft === currentRight) continue;
        if (
            currentLeft === null ||
            currentRight === null ||
            typeof currentLeft !== "object" ||
            typeof currentRight !== "object"
        )
            return false;
        if (Array.isArray(currentLeft) || Array.isArray(currentRight)) {
            if (
                !Array.isArray(currentLeft) ||
                !Array.isArray(currentRight) ||
                currentLeft.length !== currentRight.length
            ) {
                return false;
            }
            for (let index = 0; index < currentLeft.length; index += 1) {
                const leftValue = currentLeft[index];
                const rightValue = currentRight[index];
                if (leftValue === undefined || rightValue === undefined)
                    return false;
                pending.push([leftValue, rightValue]);
            }
            continue;
        }
        const leftKeys = Object.keys(currentLeft);
        const rightKeys = Object.keys(currentRight);
        if (leftKeys.length !== rightKeys.length) return false;
        for (const key of leftKeys) {
            if (!Object.hasOwn(currentRight, key)) return false;
            const leftValue = currentLeft[key];
            const rightValue = currentRight[key];
            if (leftValue === undefined || rightValue === undefined)
                return false;
            pending.push([leftValue, rightValue]);
        }
    }
    return true;
};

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

export class SystemOneProviderError extends Error {
    readonly usage: readonly SystemOneUsageAttempt[];

    constructor(message: string, usage: readonly SystemOneUsageAttempt[]) {
        super(message);
        this.name = "SystemOneProviderError";
        this.usage = usage;
    }
}

export class SystemOneInputLimitError extends SystemOneProviderError {
    constructor(message: string, usage: readonly SystemOneUsageAttempt[]) {
        super(message, usage);
        this.name = "SystemOneInputLimitError";
    }
}

export class SystemOneReadinessError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SystemOneReadinessError";
    }
}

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
