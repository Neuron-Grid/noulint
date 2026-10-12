import type { ClefModel } from "@/src/type/api/config.ts";
import type { Fetch, NoulQuestion } from "@/src/type/review/request.ts";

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
 * Creates a synthetic HTTP boundary for CLEF provider tests. Usage grows with
 * the serialized request state and stops at the configured counter ceiling.
 * @param options Counter ceiling and optional answer/usage fixtures.
 */
export const createClefTestTransport = (
    options: ClefTestTransportOptions = {},
) => {
    let ceiling = options.ceiling ?? 50_000;
    const stateCharactersPerToken = options.stateCharactersPerToken ?? 1;
    const requests: ClefCapturedRequest[] = [];
    const usageOffsets = new Map<string, number>();
    const fetch: Fetch = async (url, init) => {
        const body = parseRequestBody(String(init?.body));
        const fixedTokens = 100 + JSON.stringify(body.questions).length;
        const overrides = options.inputTokenOverridesByState?.[body.state];
        const adjustment =
            options.inputTokenAdjustmentsByState?.[body.state]?.[
                usageOffsets.get(body.state) ?? 0
            ] ?? 0;
        const usageOffset = usageOffsets.get(body.state) ?? 0;
        const inputTokens =
            overrides?.[usageOffset] ??
            Math.min(
                ceiling,
                fixedTokens +
                    Math.floor(body.state.length / stateCharactersPerToken) +
                    adjustment,
            );
        usageOffsets.set(body.state, usageOffset + 1);
        const usage = { input_tokens: inputTokens, output_tokens: 1 };
        requests.push({ url, init, body, usage });
        const answers = Object.fromEntries(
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
        );
        return Response.json({
            success: true,
            errors: [],
            messages: [],
            result: {
                model: body.model,
                answers,
                usage,
            },
        });
    };
    return {
        fetch,
        requests,
        setCeiling: (nextCeiling: number) => {
            ceiling = nextCeiling;
        },
    };
};
