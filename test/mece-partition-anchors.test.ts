import { expect, test } from "bun:test";

import { hashJson } from "@/src/audit/coverage.ts";
import {
    createMeceCertificate,
    createMecePlan,
    verifyMeceCertificate,
} from "@/src/audit/mece.ts";
import { binding, question } from "@/test/mece-test-helpers.ts";
import {
    evaluateAll,
    multiFileProject,
} from "@/test/partition-test-helpers.ts";

const DETAIL_POLICY = "Evaluate only the named candidate.";

const anchoredPlan = () =>
    createMecePlan(multiFileProject(), binding, {
        questions: {
            "F01_SHARED_MUTABLE_STATE:c1": question(
                "Is candidate c1 a violation?",
            ),
            "F01_SHARED_MUTABLE_STATE:c2": question(
                "Is candidate c2 a violation?",
            ),
            "F01_SHARED_MUTABLE_STATE:c3": question(
                "Is candidate c3 a violation?",
            ),
            "F02_MUTATION_SCOPE:c4": question("Is candidate c4 a violation?"),
        },
        questionAnchors: {
            "F01_SHARED_MUTABLE_STATE:c1": [
                { path: "src/c.ts", startLine: 1, endLine: 5 },
            ],
            "F01_SHARED_MUTABLE_STATE:c2": [
                { path: "src/a.ts", startLine: 10, endLine: 20 },
                { path: "src/e.ts", startLine: 1, endLine: 2 },
            ],
            "F01_SHARED_MUTABLE_STATE:c3": [
                { path: "src/deleted.ts", startLine: 1, endLine: 3 },
            ],
        },
        detailFocusPolicy: DETAIL_POLICY,
    });

const expectForgedAssignmentsRejected = (
    plan: ReturnType<typeof anchoredPlan>,
    certificate: ReturnType<typeof createMeceCertificate>,
) => {
    const { certificateHash: _hash, ...body } = certificate;
    const forgedBody = {
        ...body,
        partitionPlans: body.partitionPlans.map((recorded) => ({
            ...recorded,
            assignments: recorded.assignments.slice(1),
        })),
    };
    expect(
        verifyMeceCertificate(plan, {
            ...forgedBody,
            certificateHash: hashJson(forgedBody),
        }),
    ).toBe(false);
};

test("anchored detail questions are asked only in partitions holding their lines", () => {
    const plan = anchoredPlan();
    const partitionPlan = plan.partitionPlans[0];
    if (partitionPlan === undefined) throw new Error("Expected a plan.");
    const indexes = (obligationId: string) =>
        plan.requests
            .filter(({ obligationIds }) => obligationIds.includes(obligationId))
            .map(
                ({ partitionId }) =>
                    partitionPlan.partitions.find(
                        ({ id }) => id === partitionId,
                    )?.index,
            )
            .toSorted();

    expect(plan.partitionPlans).toHaveLength(1);
    expect(partitionPlan.method).toBe("source-unit-packing");
    expect(partitionPlan.partitions).toHaveLength(3);
    expect(
        plan.ruleManifest.rules.map(({ id, contextPolicy }) => [
            id,
            contextPolicy,
        ]),
    ).toEqual([
        ["F01_SHARED_MUTABLE_STATE:c1", "source-partitions"],
        ["F01_SHARED_MUTABLE_STATE:c2", "source-partitions"],
        ["F01_SHARED_MUTABLE_STATE:c3", "source-partitions"],
        ["F02_MUTATION_SCOPE:c4", "source-partitions"],
    ]);
    expect(indexes("project:F01_SHARED_MUTABLE_STATE:c1")).toEqual([1]);
    expect(indexes("project:F01_SHARED_MUTABLE_STATE:c2")).toEqual([0, 2]);
    // An anchor outside the partitioned files falls back to every partition.
    expect(indexes("project:F01_SHARED_MUTABLE_STATE:c3")).toEqual([0, 1, 2]);
    expect(indexes("project:F02_MUTATION_SCOPE:c4")).toEqual([0, 1, 2]);
    expect(
        partitionPlan.assignments.map(({ obligationId }) => obligationId),
    ).toEqual([
        "project:F01_SHARED_MUTABLE_STATE:c1",
        "project:F01_SHARED_MUTABLE_STATE:c2",
        "project:F01_SHARED_MUTABLE_STATE:c3",
    ]);

    const certificate = createMeceCertificate(plan, evaluateAll(plan));
    expect(certificate.evaluations).toHaveLength(1 + 2 + 3 + 3);
    expect(
        certificate.aggregation.results.map(
            ({ partitionCount }) => partitionCount,
        ),
    ).toEqual([1, 2, 3, 3]);
    expect(verifyMeceCertificate(plan, certificate)).toBe(true);

    expectForgedAssignmentsRejected(plan, certificate);
});

test("questions without a built-in parent keep the whole-context contract", () => {
    const plan = createMecePlan(multiFileProject(), binding, {
        questions: { "custom-question": question() },
    });

    expect(plan.ruleManifest.rules[0]?.contextPolicy).toBeUndefined();
    expect(plan.partitionPlans[0]?.method).toBe("whole-context");
    expect(plan.requests.every(({ admitted }) => !admitted)).toBe(true);
});

test("context anchors must be valid and name supplied derived questions", () => {
    const input = multiFileProject(1);
    const questions = { "F01_SHARED_MUTABLE_STATE:c1": question() };

    expect(() =>
        createMecePlan(input, binding, {
            questions,
            questionAnchors: {
                "F01_SHARED_MUTABLE_STATE:c1": [
                    { path: "src/a.ts", startLine: 5, endLine: 4 },
                ],
            },
        }),
    ).toThrow(/invalid context anchors/);
    expect(() =>
        createMecePlan(input, binding, {
            questions,
            questionAnchors: {
                "F01_SHARED_MUTABLE_STATE:c9": [
                    { path: "src/a.ts", startLine: 1, endLine: 1 },
                ],
            },
        }),
    ).toThrow(/must name supplied derived questions/);
    expect(() =>
        createMecePlan(input, binding, {
            questions: { "custom-question": question() },
            questionAnchors: {
                "custom-question": [
                    { path: "src/a.ts", startLine: 1, endLine: 1 },
                ],
            },
        }),
    ).toThrow(/invalid context anchors/);
});
