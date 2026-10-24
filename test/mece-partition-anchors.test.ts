import { expect, test } from "bun:test";
import type { AuditRuleDefinition } from "@/src/audit/audit-rules.ts";
import { hashJson } from "@/src/audit/coverage.ts";
import {
    createMeceCertificate,
    createMecePlan,
    verifyMeceCertificate,
} from "@/src/audit/mece.ts";
import { binding, customRule, question } from "@/test/mece-test-helpers.ts";
import {
    evaluateAll,
    multiFileProject,
    partitionedRules,
} from "@/test/partition-test-helpers.ts";

const DETAIL_POLICY = "Evaluate only the named candidate.";

const anchoredRule = (
    id: string,
    parentRuleId: string,
    contextAnchors?: AuditRuleDefinition["contextAnchors"],
) => {
    const parent = partitionedRules.find((rule) => rule.id === parentRuleId);
    if (parent === undefined) throw new Error("Expected a parent rule.");
    return {
        ...parent,
        id,
        questionId: id,
        ...(contextAnchors === undefined ? {} : { contextAnchors }),
    };
};

const anchoredRules = [
    anchoredRule("F01_SHARED_MUTABLE_STATE:c1", "F01_SHARED_MUTABLE_STATE", [
        { path: "src/c.ts", startLine: 1, endLine: 5 },
    ]),
    anchoredRule("F01_SHARED_MUTABLE_STATE:c2", "F01_SHARED_MUTABLE_STATE", [
        { path: "src/a.ts", startLine: 10, endLine: 20 },
        { path: "src/e.ts", startLine: 1, endLine: 2 },
    ]),
    anchoredRule("F01_SHARED_MUTABLE_STATE:c3", "F01_SHARED_MUTABLE_STATE", [
        { path: "src/deleted.ts", startLine: 1, endLine: 3 },
    ]),
    anchoredRule("F02_MUTATION_SCOPE:c4", "F02_MUTATION_SCOPE"),
];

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
        rules: anchoredRules,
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

test("built-in detail questions inherit source partitions and their candidate anchors", () => {
    const plan = createMecePlan(multiFileProject(), binding, {
        questions: { "F01_SHARED_MUTABLE_STATE:c1": question() },
        questionAnchors: {
            "F01_SHARED_MUTABLE_STATE:c1": [
                { path: "src/a.ts", startLine: 1, endLine: 2 },
            ],
        },
    });

    expect(plan.ruleManifest.rules).toEqual([
        expect.objectContaining({
            id: "F01_SHARED_MUTABLE_STATE:c1",
            version: 3,
            origin: "derived",
            contextPolicy: "source-partitions",
            contextAnchors: [{ path: "src/a.ts", startLine: 1, endLine: 2 }],
        }),
    ]);
    const partitionPlan = plan.partitionPlans[0];
    if (partitionPlan === undefined) throw new Error("Expected a plan.");
    expect(partitionPlan).toMatchObject({
        method: "source-unit-packing",
        evaluationScope: "partition-local",
        targetRequestBytes: 24_000,
        admitted: true,
    });
    const assignment = partitionPlan.assignments.find(
        ({ obligationId }) =>
            obligationId === "project:F01_SHARED_MUTABLE_STATE:c1",
    );
    if (assignment === undefined)
        throw new Error("Expected the anchored obligation assignment.");
    expect(assignment.partitionIds).toHaveLength(1);
    const assignedPartition = partitionPlan.partitions.find(
        ({ id }) => id === assignment.partitionIds[0],
    );
    expect(
        assignedPartition?.chunks.some(
            ({ path, startLine, endLine }) =>
                path === "src/a.ts" && startLine <= 2 && endLine >= 1,
        ),
    ).toBe(true);
    expect(plan.requests.map(({ partitionId }) => partitionId)).toEqual([
        ...assignment.partitionIds,
    ]);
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
            rules: [
                {
                    ...customRule("global", ["@target"]),
                    contextPolicy: "source-partitions",
                    contextAnchors: [
                        { path: "src/a.ts", startLine: 5, endLine: 4 },
                    ],
                },
            ],
            questions: { "test-rule": question() },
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
