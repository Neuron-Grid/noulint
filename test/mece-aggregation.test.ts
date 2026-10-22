import { expect, test } from "bun:test";

import { aggregateMeceEvaluations } from "@/src/audit/mece/aggregation.ts";
import { createMecePlan } from "@/src/audit/mece.ts";
import {
    bindingWithStateBudget,
    evaluateAll,
    multiFileProject,
    partitionedRules,
} from "@/test/partition-test-helpers.ts";

const partitionedPlan = () =>
    createMecePlan(multiFileProject(), bindingWithStateBudget(20_000), {
        rules: partitionedRules,
    });

test("aggregation takes the maximum over every planned partition answer", () => {
    const plan = partitionedPlan();
    const results = aggregateMeceEvaluations(plan, evaluateAll(plan));

    expect(results).toHaveLength(plan.obligations.length);
    for (const result of results) {
        expect(result.partitionCount).toBeGreaterThan(1);
        expect(result.decisivePartitionIds.length).toBeGreaterThan(0);
    }
});

test("aggregation rejects a partition status that does not match its probability", () => {
    const plan = partitionedPlan();
    const [first, ...rest] = evaluateAll(plan, () => 0.1);
    if (first === undefined || first.questionState !== "answered")
        throw new Error("Expected an answered evaluation.");

    expect(() =>
        aggregateMeceEvaluations(plan, [
            { ...first, status: "BLOCK" },
            ...rest,
        ]),
    ).toThrow("partition status that does not match its probability");
});

test("aggregation rejects an unplanned pair even when the evaluation count matches", () => {
    const plan = partitionedPlan();
    const [first, ...rest] = evaluateAll(plan);
    if (first === undefined) throw new Error("Expected an evaluation.");

    expect(() =>
        aggregateMeceEvaluations(plan, [
            { ...first, partitionId: "partition:unplanned" },
            ...rest,
        ]),
    ).toThrow(
        "MECE aggregation received an unknown or missing partition evaluation.",
    );
});
