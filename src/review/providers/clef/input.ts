import { hash } from "@/src/review/audit/value.ts";
import { decisionInputHash } from "@/src/review/system-one-request.ts";
import type { ClefModel } from "@/src/type/api/config.ts";
import type { DecisionInput, NoulQuestion } from "@/src/type/review/request.ts";
import {
    canonicalJson,
    checkPlainJson,
    isPlainRecord,
    isRecord,
} from "./input-json.ts";

export type ClefPreparedInput = {
    state: string;
    wireQuestions: Record<string, NoulQuestion>;
    ids: Array<{ internal: string; wire: string }>;
    requestHash: string;
    sourceHash: string;
    questionSetHash: string;
};

const hasExactKeys = (
    value: unknown,
    keys: readonly string[],
): value is Record<string, unknown> =>
    isRecord(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key));

type InputCheck<Value> =
    | { ok: true; value: Value }
    | { ok: false; message: string };
export type ClefInputPreparation = InputCheck<ClefPreparedInput>;

const invalidInput = (message: string) => ({ ok: false as const, message });

const validateQuestion = (value: unknown) => {
    if (
        !isPlainRecord(value) ||
        value["type"] !== "noul" ||
        typeof value["instructions"] !== "string" ||
        value["instructions"].trim().length === 0
    ) {
        return invalidInput("Invalid Clef question. No request was sent.");
    }
    const hasCriteria = Object.hasOwn(value, "criteria");
    const expectedKeys = hasCriteria
        ? ["type", "instructions", "criteria"]
        : ["type", "instructions"];
    if (!hasExactKeys(value, expectedKeys))
        return invalidInput("Invalid Clef question. No request was sent.");
    if (!hasCriteria)
        return {
            ok: true as const,
            value: {
                type: "noul",
                instructions: value["instructions"],
            } satisfies NoulQuestion,
        };
    const criteria = value["criteria"];
    if (
        !isPlainRecord(criteria) ||
        !hasExactKeys(criteria, ["true", "false"]) ||
        typeof criteria["true"] !== "string" ||
        typeof criteria["false"] !== "string"
    ) {
        return invalidInput(
            "Invalid Clef question criteria. No request was sent.",
        );
    }
    return {
        ok: true as const,
        value: {
            type: "noul",
            instructions: value["instructions"],
            criteria: { true: criteria["true"], false: criteria["false"] },
        } satisfies NoulQuestion,
    };
};

const isDecisionInputSnapshot = (value: unknown): value is DecisionInput => {
    if (!isPlainRecord(value)) return false;
    const state = value["state"];
    const questions = value["questions"];
    return (
        (typeof state === "string" || isPlainRecord(state)) &&
        isPlainRecord(questions) &&
        Object.values(questions).every(
            (question) => validateQuestion(question).ok,
        )
    );
};

/** A string state is sent as is; a plain JSON object state is sent as canonical JSON. */
const wireState = (stateValue: unknown) => {
    if (typeof stateValue === "string")
        return { ok: true as const, value: stateValue };
    const serialized: InputCheck<string> = isPlainRecord(stateValue)
        ? canonicalJson(stateValue)
        : invalidInput("Invalid Clef input. No request was sent.");
    return serialized.ok
        ? serialized
        : invalidInput("Invalid Clef input. No request was sent.");
};

const prepareQuestions = (
    questionsValue: Record<string, unknown>,
    model: ClefModel,
) => {
    const entries = Object.entries(questionsValue);
    if (entries.length < 1 || entries.length > 64) {
        return invalidInput(
            "Clef requires between 1 and 64 questions. No request was sent.",
        );
    }
    const checkedQuestions = entries.map(([internal, rawQuestion], index) => {
        if (internal.length === 0)
            return invalidInput(
                "Invalid Clef question ID. No request was sent.",
            );
        const question = validateQuestion(rawQuestion);
        return question.ok
            ? {
                  ok: true as const,
                  value: {
                      internal,
                      wire: `q${index}`,
                      question: question.value,
                  },
              }
            : question;
    });
    const invalidQuestion = checkedQuestions.find((checked) => !checked.ok);
    if (invalidQuestion !== undefined && !invalidQuestion.ok)
        return invalidQuestion;
    const questions = checkedQuestions.flatMap((checked) =>
        checked.ok ? [checked.value] : [],
    );
    const questionSet = questions.map(({ internal, question }) => [
        internal,
        question,
    ]);
    const canonicalQuestions = canonicalJson({ model, questions: questionSet });
    if (!canonicalQuestions.ok) return canonicalQuestions;
    return {
        ok: true as const,
        value: {
            wireQuestions: Object.fromEntries(
                questions.map(({ wire, question }) => [wire, question]),
            ),
            ids: questions.map(({ internal, wire }) => ({ internal, wire })),
            questionSetHash: hash(canonicalQuestions.value),
        },
    };
};

/** Validates runtime input and returns either a prepared CLEF request or a failure message. */
export const checkClefInput = (
    input: DecisionInput,
    model: ClefModel,
): ClefInputPreparation => {
    const inputCheck = checkPlainJson(input);
    if (!inputCheck.ok)
        return invalidInput("Invalid Clef input. No request was sent.");
    const value = inputCheck.value;
    if (!isPlainRecord(value))
        return invalidInput("Invalid Clef input. No request was sent.");
    const stateValue = value["state"];
    const questionsValue = value["questions"];
    if (!isPlainRecord(questionsValue))
        return invalidInput("Invalid Clef input. No request was sent.");

    const state = wireState(stateValue);
    if (!state.ok)
        return invalidInput("Invalid Clef input. No request was sent.");

    const questions = prepareQuestions(questionsValue, model);
    if (!questions.ok) return questions;
    if (!isDecisionInputSnapshot(value))
        return invalidInput("Invalid Clef input. No request was sent.");
    return {
        ok: true as const,
        value: {
            requestHash: decisionInputHash(value),
            state: state.value,
            wireQuestions: questions.value.wireQuestions,
            ids: questions.value.ids,
            sourceHash: hash(state.value),
            questionSetHash: questions.value.questionSetHash,
        },
    };
};

/**
 * Validates runtime CLEF input and returns the legacy prepared-input value.
 * Invalid input throws its stable diagnostic message.
 * @param input Review state and questions supplied to the provider.
 * @param model Selected Cloudflare CLEF model.
 */
export const prepareClefInput = (input: DecisionInput, model: ClefModel) => {
    const checked = checkClefInput(input, model);
    if (!checked.ok) throw new Error(checked.message);
    return checked.value;
};

export { hasExactKeys, isRecord };
