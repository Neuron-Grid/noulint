import { expect, test } from "bun:test";

import {
    answerDiagnostics,
    readBoundedJson,
} from "@/scripts/system-one-verification/diagnostics.ts";

test("answer diagnostics maps sequential IDs to request order and reports observed scores", () => {
    const init: RequestInit = {
        body: JSON.stringify({
            questions: {
                "rule:add": { type: "noul" },
                "score:quality": { type: "score" },
            },
        }),
    };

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
