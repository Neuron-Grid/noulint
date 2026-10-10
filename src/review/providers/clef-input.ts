import { createHash } from "node:crypto";

import { decisionInputHash } from "@/src/review/decision.ts";
import type { ClefModel } from "@/src/type/api/config.ts";
import type { DecisionInput, NoulQuestion } from "@/src/type/review/request.ts";

export type ClefPreparedInput = {
    state: string;
    wireQuestions: Record<string, NoulQuestion>;
    ids: Array<{ internal: string; wire: string }>;
    requestHash: string;
    sourceHash: string;
    questionSetHash: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
    isRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
        Object.getPrototypeOf(value) === null);

const hasExactKeys = (
    value: unknown,
    keys: readonly string[],
): value is Record<string, unknown> =>
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));

const canonicalJson = (value: unknown) => {
    const active = new WeakSet<object>();
    const validate = (entry: unknown) => {
        if (
            entry === null ||
            typeof entry === "string" ||
            typeof entry === "boolean"
        )
            return;
        if (typeof entry === "number") {
            if (!Number.isFinite(entry))
                throw new Error("Invalid JSON number.");
            return;
        }
        if (typeof entry !== "object") throw new Error("Invalid JSON value.");
        if (active.has(entry)) throw new Error("Cyclic JSON value.");
        active.add(entry);
        try {
            if (Array.isArray(entry)) {
                if (
                    Object.getPrototypeOf(entry) !== Array.prototype ||
                    Reflect.ownKeys(entry).length !== entry.length + 1
                ) {
                    throw new Error("Invalid JSON array.");
                }
                for (let index = 0; index < entry.length; index += 1) {
                    const descriptor = Object.getOwnPropertyDescriptor(
                        entry,
                        String(index),
                    );
                    if (
                        descriptor === undefined ||
                        !("value" in descriptor) ||
                        !descriptor.enumerable
                    ) {
                        throw new Error("Invalid JSON array item.");
                    }
                    validate(descriptor.value);
                }
                return;
            }
            if (!isPlainRecord(entry)) throw new Error("Invalid JSON object.");
            const ownKeys = Reflect.ownKeys(entry);
            const keys = Object.keys(entry);
            if (ownKeys.length !== keys.length)
                throw new Error("Invalid JSON object key.");
            for (const key of keys) {
                const descriptor = Object.getOwnPropertyDescriptor(entry, key);
                if (
                    descriptor === undefined ||
                    !("value" in descriptor) ||
                    !descriptor.enumerable
                ) {
                    throw new Error("Invalid JSON object property.");
                }
                validate(descriptor.value);
            }
        } finally {
            active.delete(entry);
        }
    };
    validate(value);
    const serialized = JSON.stringify(value, (_key, entry: unknown) =>
        isPlainRecord(entry)
            ? Object.fromEntries(
                  Object.keys(entry)
                      .sort()
                      .map((key) => [key, Reflect.get(entry, key)]),
              )
            : entry,
    );
    if (typeof serialized !== "string") throw new Error("Invalid JSON value.");
    return serialized;
};

const validateQuestion = (value: unknown) => {
    if (
        !isPlainRecord(value) ||
        value["type"] !== "noul" ||
        typeof value["instructions"] !== "string" ||
        value["instructions"].trim().length === 0
    ) {
        throw new Error("Invalid Clef question. No request was sent.");
    }
    const hasCriteria = Object.hasOwn(value, "criteria");
    const expectedKeys = hasCriteria
        ? ["type", "instructions", "criteria"]
        : ["type", "instructions"];
    if (!hasExactKeys(value, expectedKeys))
        throw new Error("Invalid Clef question. No request was sent.");
    if (!hasCriteria)
        return {
            type: "noul",
            instructions: value["instructions"],
        } satisfies NoulQuestion;
    const criteria = value["criteria"];
    if (
        !isPlainRecord(criteria) ||
        !hasExactKeys(criteria, ["true", "false"]) ||
        typeof criteria["true"] !== "string" ||
        typeof criteria["false"] !== "string"
    ) {
        throw new Error("Invalid Clef question criteria. No request was sent.");
    }
    return {
        type: "noul",
        instructions: value["instructions"],
        criteria: { true: criteria["true"], false: criteria["false"] },
    } satisfies NoulQuestion;
};

const sha256 = (value: string) =>
    createHash("sha256").update(value, "utf8").digest("hex");

/**
 * Validates runtime CLEF input and creates stable wire state and question fingerprints.
 * @param input Review state and questions supplied to the provider.
 * @param model Selected Cloudflare CLEF model.
 */
export const prepareClefInput = (input: DecisionInput, model: ClefModel) => {
    const requestHash = decisionInputHash(input);
    const value: unknown = input;
    if (!isPlainRecord(value))
        throw new Error("Invalid Clef input. No request was sent.");
    const stateValue = value["state"];
    const questionsValue = value["questions"];
    if (!isPlainRecord(questionsValue))
        throw new Error("Invalid Clef input. No request was sent.");

    let state: string;
    try {
        if (typeof stateValue === "string") state = stateValue;
        else if (isPlainRecord(stateValue)) state = canonicalJson(stateValue);
        else throw new Error("Invalid state.");
    } catch {
        throw new Error("Invalid Clef input. No request was sent.");
    }

    const entries = Object.entries(questionsValue);
    if (entries.length < 1 || entries.length > 64) {
        throw new Error(
            "Clef requires between 1 and 64 questions. No request was sent.",
        );
    }
    const ids = entries.map(([internal, question], index) => {
        if (internal.length === 0)
            throw new Error("Invalid Clef question ID. No request was sent.");
        return {
            internal,
            wire: `q${index}`,
            question: validateQuestion(question),
        };
    });
    const wireQuestions = Object.fromEntries(
        ids.map(({ wire, question }) => [wire, question]),
    );
    const questionSet = ids.map(({ internal, question }) => [
        internal,
        question,
    ]);
    return {
        requestHash,
        state,
        wireQuestions,
        ids: ids.map(({ internal, wire }) => ({ internal, wire })),
        sourceHash: sha256(state),
        questionSetHash: sha256(
            canonicalJson({ model, questions: questionSet }),
        ),
    };
};

export { hasExactKeys, isRecord };
