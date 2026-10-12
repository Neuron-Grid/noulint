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

type JsonIssue = string | null;

/** The issue of an own enumerable data property, or of its JSON value. */
const dataPropertyIssue = (
    owner: object,
    key: string,
    ancestors: readonly object[],
    invalidProperty: string,
): JsonIssue => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    return descriptor === undefined ||
        !("value" in descriptor) ||
        !descriptor.enumerable
        ? invalidProperty
        : jsonIssue(descriptor.value, ancestors);
};

const arrayIssue = (entry: unknown[], ancestors: readonly object[]) =>
    Object.getPrototypeOf(entry) !== Array.prototype ||
    Reflect.ownKeys(entry).length !== entry.length + 1
        ? "Invalid JSON array."
        : Array.from(entry.keys()).reduce<JsonIssue>(
              (issue, index) =>
                  issue ??
                  dataPropertyIssue(
                      entry,
                      String(index),
                      ancestors,
                      "Invalid JSON array item.",
                  ),
              null,
          );

const objectIssue = (entry: object, ancestors: readonly object[]) => {
    if (!isPlainRecord(entry)) return "Invalid JSON object.";
    const keys = Object.keys(entry);
    if (Reflect.ownKeys(entry).length !== keys.length)
        return "Invalid JSON object key.";
    return keys.reduce<JsonIssue>(
        (issue, key) =>
            issue ??
            dataPropertyIssue(
                entry,
                key,
                ancestors,
                "Invalid JSON object property.",
            ),
        null,
    );
};

/** The first reason a value is not plain, acyclic JSON, or null when it is. */
const jsonIssue = (entry: unknown, ancestors: readonly object[]): JsonIssue => {
    if (
        entry === null ||
        typeof entry === "string" ||
        typeof entry === "boolean"
    )
        return null;
    if (typeof entry === "number")
        return Number.isFinite(entry) ? null : "Invalid JSON number.";
    if (typeof entry !== "object") return "Invalid JSON value.";
    if (ancestors.includes(entry)) return "Cyclic JSON value.";
    const path = [...ancestors, entry];
    return Array.isArray(entry)
        ? arrayIssue(entry, path)
        : objectIssue(entry, path);
};

/** Serializes plain JSON with object keys sorted; non-JSON values throw. */
const canonicalJson = (value: unknown) => {
    const issue = jsonIssue(value, []);
    if (issue !== null) throw new Error(issue);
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

/** A string state is sent as is; an object state is sent as canonical JSON. */
const wireState = (stateValue: unknown) => {
    try {
        if (typeof stateValue === "string") return stateValue;
        if (isPlainRecord(stateValue)) return canonicalJson(stateValue);
    } catch {
        // Fall through to the fixed invalid-input failure.
    }
    throw new Error("Invalid Clef input. No request was sent.");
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

    const state = wireState(stateValue);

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
