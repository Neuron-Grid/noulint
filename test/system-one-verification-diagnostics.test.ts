import { expect, test } from "bun:test";

import {
    answerDiagnostics,
    readBoundedJson,
} from "@/scripts/system-one-verification/diagnostics.ts";
import { main } from "@/scripts/verify-system-one.ts";
import type {
    SystemOneAnswer,
    SystemOneQuestionType,
} from "@/src/audit/system-one/model.ts";
import { providerCases, wrapResponse } from "@/test/system-one-test-helpers.ts";

const requestInitFor = (types: Record<string, SystemOneQuestionType>) =>
    ({
        body: JSON.stringify({
            questions: Object.fromEntries(
                Object.entries(types).map(([id, type]) => [id, { type }]),
            ),
        }),
    }) satisfies RequestInit;

const verificationAnswers = {
    "rule:add": { type: "noul", noul: 0.99 },
    "choice:behavior": {
        type: "choice",
        choice: "adds",
        confidence: 0.9,
        probabilities: { adds: 0.9, subtracts: 0.1 },
    },
    "score:quality": {
        type: "score",
        score: 1.7,
        confidence: 0.8,
        legend: {
            "0": "Incorrect",
            "1": "Partly correct",
            "2": "Correct",
        },
        probabilities: { "0": 0.1, "1": 0.1, "2": 0.8 },
    },
} satisfies Record<string, SystemOneAnswer>;

const verificationEnvironment = {
    TYPESAFE_API_KEY: "local-only-system-one-check",
    CLOUDFLARE_API_TOKEN: "local-only-system-one-check",
    CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
};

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

test.each(
    providerCases.filter(
        ({ providerId }) =>
            providerId === "typesafe" || providerId === "cloudflare",
    ),
)(
    "$name verification reports local budget applicability and reaches the normal probe",
    async (providerCase) => {
        const isJev = providerCase.modelId === "jev";
        const sent: RequestInit[] = [];
        const logs: string[] = [];
        const errors: string[] = [];
        const code = await main(
            [
                "--run",
                "--model",
                providerCase.modelId,
                ...(isJev ? [] : ["--experimental-opt-in"]),
            ],
            {
                environment: verificationEnvironment,
                now: () => 17,
                transport: async (_input, init) => {
                    if (init === undefined)
                        throw new Error("Missing verification request.");
                    sent.push(init);
                    const result = {
                        model: providerCase.reportedModel,
                        answers: Object.fromEntries(
                            Object.entries(verificationAnswers).map(
                                ([id, answer], index) => [
                                    isJev ? id : `q${index}`,
                                    answer,
                                ],
                            ),
                        ),
                        usage: { input_tokens: 17, output_tokens: 5 },
                    };
                    return new Response(
                        wrapResponse(providerCase, JSON.stringify(result)),
                    );
                },
                output: {
                    log: (line) => logs.push(line),
                    error: (line) => errors.push(line),
                },
            },
        );
        expect(code).toBe(0);
        expect(errors).toEqual([]);
        expect(sent).toHaveLength(1);
        expect(String(sent[0]?.body)).toContain("雪だるま");
        expect(logs.map((line) => JSON.parse(line).outcome)).toEqual([
            isJev
                ? "local-byte-budget-not-configured"
                : "local-invalid-rejected",
            "succeeded",
        ]);
        const report = JSON.parse(logs[1] ?? "null");
        expect(report.usage).toMatchObject({
            evaluationAttempts: 0,
            conformanceAttempts: 1,
            retryAttempts: 0,
        });
    },
);

test.each([
    { status: 503, body: "untrusted provider text" },
    {
        status: 200,
        body: JSON.stringify({
            model: "jev-1.14.0",
            answers: {
                ...verificationAnswers,
                "score:quality": {
                    ...verificationAnswers["score:quality"],
                    score: 1.99,
                    probabilities: { "0": 0, "1": 0, "2": 1 },
                },
            },
            usage: { input_tokens: 425, output_tokens: 71 },
        }),
    },
])(
    "Jev verification retains a rejected HTTP $status probe without retry",
    async ({ status, body }) => {
        const logs: string[] = [];
        const errors: string[] = [];
        let requests = 0;
        const code = await main(["--run", "--model", "jev", "--diagnose"], {
            environment: verificationEnvironment,
            now: () => 17,
            transport: async () => {
                requests += 1;
                return new Response(body, { status });
            },
            output: {
                log: (line) => logs.push(line),
                error: (line) => errors.push(line),
            },
        });
        expect(code).toBe(2);
        expect(requests).toBe(1);
        expect(JSON.parse(errors[0] ?? "null")).toMatchObject({
            outcome: "failed",
            usage: {
                conformanceAttempts: 1,
                failedAttempts: 1,
                retryAttempts: 0,
            },
        });
        expect([...logs, ...errors].join("\n")).not.toContain(
            "untrusted provider text",
        );
    },
);
