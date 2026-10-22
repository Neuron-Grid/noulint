import { expect, test } from "bun:test";

import {
    answerDiagnostics,
    readBoundedJson,
} from "@/scripts/system-one-verification/diagnostics.ts";
import type { SystemOneQuestionType } from "@/src/audit/system-one/model.ts";

const requestInitFor = (types: Record<string, SystemOneQuestionType>) =>
    ({
        body: JSON.stringify({
            questions: Object.fromEntries(
                Object.entries(types).map(([id, type]) => [id, { type }]),
            ),
        }),
    }) satisfies RequestInit;

test("answer diagnostics maps sequential IDs to request order and reports observed scores", () => {
    const init = requestInitFor({
        "rule:add": "noul",
        "score:quality": "score",
    });

    expect(
        answerDiagnostics(
            {
                result: {
                    answers: {
                        q1: {
                            type: "score",
                            score: 1.5,
                            legend: { "0": "low", "1": "mid", "2": "high" },
                            probabilities: {
                                "0": 0.25,
                                "1": 0.5,
                                "2": 0.25,
                            },
                        },
                        q0: { type: "noul", noul: 0.75 },
                    },
                },
            },
            init,
        ),
    ).toEqual([
        {
            questionIndex: 0,
            declaredType: "noul",
            probabilityCount: 1,
            probabilitySum: 0.75,
            maximumProbability: 0.75,
            weightedScore: null,
            difference: null,
            legendKeyCount: 0,
        },
        {
            questionIndex: 1,
            declaredType: "score",
            score: 1.5,
            probabilityCount: 3,
            probabilitySum: 1,
            maximumProbability: 0.5,
            weightedScore: 1,
            difference: 0.5,
            legendKeyCount: 3,
        },
    ]);
});

test("answer diagnostics omit unknown IDs, mismatched types and provider text", () => {
    const init = requestInitFor({ rule: "noul" });
    expect(
        answerDiagnostics(
            {
                answers: {
                    rule: {
                        type: "noul",
                        noul: 0,
                        explanation: "untrusted provider text",
                    },
                    q01: { type: "noul", noul: 1 },
                    q1: { type: "noul", noul: 1 },
                    unknown: { type: "noul", noul: 1 },
                    q0: { type: "score", score: 1 },
                },
            },
            init,
        ),
    ).toEqual([
        {
            questionIndex: 0,
            declaredType: "noul",
            probabilityCount: 1,
            probabilitySum: 0,
            maximumProbability: 0,
            weightedScore: null,
            difference: null,
            legendKeyCount: 0,
        },
    ]);
});

test("answer diagnostics keep arithmetic overflow distinguishable from zero", () => {
    const init = requestInitFor({ score: "score" });
    expect(
        answerDiagnostics(
            {
                answers: {
                    score: {
                        type: "score",
                        score: 1,
                        probabilities: {
                            "1": Number.MAX_VALUE,
                            "2": Number.MAX_VALUE,
                        },
                    },
                },
            },
            init,
        ),
    ).toEqual([
        {
            questionIndex: 0,
            declaredType: "score",
            score: 1,
            probabilityCount: 2,
            probabilitySum: null,
            maximumProbability: Number.MAX_VALUE,
            weightedScore: null,
            difference: null,
            legendKeyCount: 0,
        },
    ]);
});

test.each([
    undefined,
    { body: "{" },
    { body: '{"questions":{"bad":{"type":"other"}}}' },
])(
    "answer diagnostics return no rows for malformed request metadata %j",
    (init) => {
        expect(
            answerDiagnostics(
                { answers: { q0: { type: "noul", noul: 0.75 } } },
                init,
            ),
        ).toEqual([]);
    },
);

test("bounded JSON diagnostics return undefined when the response exceeds its byte cap", async () => {
    await expect(
        readBoundedJson(new Response('{"ok":true}'), 16),
    ).resolves.toEqual({
        ok: true,
    });
    await expect(readBoundedJson(new Response('{"ok":true}'), 3)).resolves.toBe(
        undefined,
    );
});
