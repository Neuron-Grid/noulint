import { expect, test } from "bun:test";

import {
    createFailedMeceEvaluations,
    createMeceCertificate,
    createMeceEvaluation,
    createMecePlan,
} from "@/src/review/mece.ts";
import {
    binding,
    createInput,
    createResult,
    customOptions,
    customRule,
    firstRequest,
    question,
} from "@/test/mece-test-helpers.ts";

test("request planning splits question sets at the binding limit without losing obligations", () => {
    const rules = Array.from({ length: 65 }, (_, index) => {
        const id = `test-rule-${String(index + 1).padStart(2, "0")}`;
        return {
            ...customRule("global", ["@target"]),
            id,
            questionId: id,
            parentRuleId: id,
        };
    });
    const questions = Object.fromEntries(
        rules.map(({ questionId }) => [questionId, question()]),
    );
    const limitedBinding = {
        ...binding,
        capabilities: { ...binding.capabilities, maxQuestions: 64 },
    };
    const plan = createMecePlan(createInput(), limitedBinding, {
        rules,
        questions,
    });

    expect(
        plan.requests
            .map(({ request }) => Object.keys(request.questions).length)
            .toSorted(),
    ).toEqual([1, 64]);
    expect(plan.requests.every(({ admitted }) => admitted)).toBe(true);
    expect(plan.contextPlans).toHaveLength(65);
    expect(
        plan.requests.flatMap(({ obligationIds }) => obligationIds).toSorted(),
    ).toEqual(plan.obligations.map(({ id }) => id).toSorted());
    expect(new Set(plan.requests.map(({ hashes }) => hashes.state)).size).toBe(
        1,
    );
});

test("request batching greedily respects body budgets while retaining the full state", () => {
    const rules = ["batch-a", "batch-b", "batch-c"].map((id) => ({
        ...customRule("global", ["@target"]),
        id,
        questionId: id,
        parentRuleId: id,
    }));
    const questions = Object.fromEntries(
        rules.map(({ questionId }) => [questionId, question("x".repeat(600))]),
    );
    const baseline = createMecePlan(createInput(), binding, {
        rules,
        questions,
    });
    const singleQuestionBodyLimit = Math.max(
        ...baseline.contextPlans.map(({ budget }) => budget.requestBytes),
    );
    const limitedBinding = {
        ...binding,
        capabilities: {
            ...binding.capabilities,
            maxBodyBytes: singleQuestionBodyLimit,
        },
    };
    const plan = createMecePlan(createInput(), limitedBinding, {
        rules,
        questions,
    });

    expect(plan.requests.length).toBeGreaterThan(1);
    expect(
        plan.requests.every(
            ({ admitted, budget }) =>
                admitted && budget.requestBytes <= singleQuestionBodyLimit,
        ),
    ).toBe(true);
    expect(new Set(plan.requests.map(({ hashes }) => hashes.state)).size).toBe(
        1,
    );
    expect(
        plan.requests.flatMap(({ obligationIds }) => obligationIds).toSorted(),
    ).toEqual(plan.obligations.map(({ id }) => id).toSorted());
    const evaluations = plan.requests.flatMap((request) =>
        createMeceEvaluation(plan, request, createResult(plan, request)),
    );
    expect(createMeceCertificate(plan, evaluations).planned).toHaveLength(3);
});

test("a single oversized question fails alone while smaller questions remain admitted", () => {
    const rules = ["small-a", "small-b", "too-large"].map((id) => ({
        ...customRule("global", ["@target"]),
        id,
        questionId: id,
        parentRuleId: id,
    }));
    const questions = Object.fromEntries(
        rules.map(({ questionId }) => [
            questionId,
            question(
                questionId === "too-large"
                    ? "x".repeat(15_000)
                    : "x".repeat(30),
            ),
        ]),
    );
    const limitedBinding = {
        ...binding,
        capabilities: {
            ...binding.capabilities,
            maxInputBytes: 10_000,
            maxBodyBytes: 20_000,
        },
    };
    const plan = createMecePlan(createInput(), limitedBinding, {
        rules,
        questions,
    });
    const requests = plan.requests.map((request) => ({
        questionIds: Object.keys(request.request.questions),
        admitted: request.admitted,
        reasons: request.reasons,
    }));

    expect(requests.filter(({ admitted }) => admitted)).toEqual([
        {
            questionIds: ["small-a", "small-b"],
            admitted: true,
            reasons: [],
        },
    ]);
    expect(requests.filter(({ admitted }) => !admitted)).toEqual([
        {
            questionIds: ["too-large"],
            admitted: false,
            reasons: ["input-byte-budget"],
        },
    ]);
    const oversizedRequest = plan.requests.find(({ admitted }) => !admitted);
    if (oversizedRequest === undefined)
        throw new Error("Expected an inadmissible request.");
    expect(
        createFailedMeceEvaluations(plan, oversizedRequest, {
            reason: "preflight",
        }).map(({ obligationId }) => obligationId),
    ).toEqual([...oversizedRequest.obligationIds]);
});

test("oversized requests stay planned but are not admitted or certified", () => {
    const tinyBinding = {
        ...binding,
        capabilities: { ...binding.capabilities, maxInputBytes: 1 },
    };
    const plan = createMecePlan(createInput(), tinyBinding, customOptions());
    const request = firstRequest(plan);

    expect(plan.requests).toHaveLength(1);
    expect(request.admitted).toBe(false);
    expect(request.reasons).toContain("input-byte-budget");
    const failed = createFailedMeceEvaluations(plan, request, {
        reason: "budget exceeded",
    });
    expect(failed).toHaveLength(1);
    expect(failed[0]?.questionState).toBe("generated-not-sent");
    expect(failed[0]?.status).toBe("ERROR");
    expect(() => createMeceCertificate(plan, failed)).toThrow();
});
