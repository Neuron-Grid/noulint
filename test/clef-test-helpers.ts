import type { Fetch } from "@/src/adapters/providers/options.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import type { ClefModel } from "@/src/config/model.ts";

type ClefWireRequest = {
    model: ClefModel;
    state: string;
    questions: Record<string, NoulQuestion>;
};

export type ClefCapturedRequest = {
    url: string;
    init: RequestInit | undefined;
    body: ClefWireRequest;
    usage: { input_tokens: number; output_tokens: number };
};

type ClefTestTransportOptions = {
    ceiling?: number;
    answerById?: Record<string, number>;
    answerByState?: Record<string, number>;
    inputTokenOverridesByState?: Record<string, readonly number[]>;
    inputTokenAdjustmentsByState?: Record<string, readonly number[]>;
    stateCharactersPerToken?: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const parseQuestion = (value: unknown): NoulQuestion => {
    if (
        !isRecord(value) ||
        value["type"] !== "noul" ||
        typeof value["instructions"] !== "string"
    ) {
        throw new Error("Invalid synthetic CLEF request question.");
    }
    const criteria = value["criteria"];
    if (criteria === undefined)
        return { type: "noul", instructions: value["instructions"] };
    if (
        !isRecord(criteria) ||
        typeof criteria["true"] !== "string" ||
        typeof criteria["false"] !== "string"
    ) {
        throw new Error("Invalid synthetic CLEF request criteria.");
    }
    return {
        type: "noul",
        instructions: value["instructions"],
        criteria: { true: criteria["true"], false: criteria["false"] },
    };
};

const parseRequestBody = (text: string): ClefWireRequest => {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value))
        throw new Error("Invalid synthetic CLEF request body.");
    const model = value["model"];
    const state = value["state"];
    const rawQuestions = value["questions"];
    if (
        (model !== "clef" && model !== "clef-flash") ||
        typeof state !== "string" ||
        !isRecord(rawQuestions)
    ) {
        throw new Error("Invalid synthetic CLEF request body.");
    }
    const questions = Object.fromEntries(
        Object.entries(rawQuestions).map(([id, question]) => [
            id,
            parseQuestion(question),
        ]),
    );
    return { model, state, questions };
};

/**
 * Synthetic input usage: fixed question tokens plus state tokens, clipped at the
 * ceiling, unless a per-state override or adjustment applies to this repetition.
 */
const syntheticInputTokens = (
    options: ClefTestTransportOptions,
    ceiling: number,
    body: ClefWireRequest,
    repetition: number,
) => {
    const stateCharactersPerToken = options.stateCharactersPerToken ?? 1;
    const fixedTokens = 100 + JSON.stringify(body.questions).length;
    const adjustment =
        options.inputTokenAdjustmentsByState?.[body.state]?.[repetition] ?? 0;
    return (
        options.inputTokenOverridesByState?.[body.state]?.[repetition] ??
        Math.min(
            ceiling,
            fixedTokens +
                Math.floor(body.state.length / stateCharactersPerToken) +
                adjustment,
        )
    );
};

const syntheticResponse = (
    options: ClefTestTransportOptions,
    body: ClefWireRequest,
    usage: ClefCapturedRequest["usage"],
) =>
    Response.json({
        success: true,
        errors: [],
        messages: [],
        result: {
            model: body.model,
            answers: Object.fromEntries(
                Object.keys(body.questions).map((id) => [
                    id,
                    {
                        type: "noul",
                        noul:
                            options.answerByState?.[body.state] ??
                            options.answerById?.[id] ??
                            0.25,
                    },
                ]),
            ),
            usage,
        },
    });

/**
 * Creates a synthetic HTTP boundary for CLEF provider tests. Usage grows with
 * the serialized request state and stops at the configured counter ceiling.
 * `setCeiling` lets a test change the provider's counter between evaluations.
 * @param options Counter ceiling and optional answer/usage fixtures.
 */
export const createClefTestTransport = (
    options: ClefTestTransportOptions = {},
) => {
    let ceiling = options.ceiling ?? 50_000;
    const requests: ClefCapturedRequest[] = [];
    const fetch: Fetch = async (url, init) => {
        const body = parseRequestBody(String(init?.body));
        const repetition = requests.filter(
            (request) => request.body.state === body.state,
        ).length;
        const usage = {
            input_tokens: syntheticInputTokens(
                options,
                ceiling,
                body,
                repetition,
            ),
            output_tokens: 1,
        };
        requests.push({ url, init, body, usage });
        return syntheticResponse(options, body, usage);
    };
    return {
        fetch,
        requests,
        setCeiling: (nextCeiling: number) => {
            ceiling = nextCeiling;
        },
    };
};
