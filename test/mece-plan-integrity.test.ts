import { expect, test } from "bun:test";

import { hashJson } from "@/src/review/audit/value.ts";

import type { MecePlan } from "@/src/review/mece/plan.ts";
import { assertPlanIntegrity } from "@/src/review/mece/plan-integrity.ts";
import { createMecePlan } from "@/src/review/mece.ts";
import {
    binding,
    createInput,
    customOptions,
    firstRequest,
} from "@/test/mece-test-helpers.ts";

type ContextPlan = MecePlan["contextPlans"][number];

const rehashPlan = (plan: MecePlan) => {
    const { planHash: _planHash, ...body } = plan;
    return { ...body, planHash: hashJson(body) };
};

// Rebind the tampered context so its outer ID cannot mask a missing inner check.
const rebindContext = (context: ContextPlan) => {
    const identity = {
        obligationId: context.obligationId,
        ruleId: context.ruleId,
        questionId: context.questionId,
        scopeId: context.scopeId,
        requiredSources: context.requiredSources,
        sourceIds: context.sourceIds,
        missingSources: context.missingSources,
        dependencyRelations: context.dependencyRelations,
        includedChunks: context.includedChunks,
        stateHash: context.stateHash,
        questionHash: context.questionHash,
        binding: context.binding,
    };
    return { ...context, id: `context:${hashJson(identity)}` };
};

const contextTampering: {
    name: string;
    change: (context: ContextPlan) => ContextPlan;
    error: RegExp;
}[] = [
    {
        name: "question content",
        change: (context) => ({
            ...context,
            request: { ...context.request, state: "forged state" },
        }),
        error: /context request does not match/,
    },
    {
        name: "missing-source classification",
        change: (context) => ({
            ...context,
            requiredSources: [...context.requiredSources, "src/missing.ts"],
        }),
        error: /context missing sources/,
    },
    {
        name: "dependency endpoints",
        change: (context) => ({
            ...context,
            dependencyRelations: [
                {
                    id: "unrepresented",
                    from: "src/a.ts",
                    to: "src/missing.ts",
                    relation: "calls",
                },
            ],
        }),
        error: /not fully represented/,
    },
    {
        name: "chunk content hash",
        change: (context) => ({
            ...context,
            includedChunks: context.includedChunks.map((chunk) => ({
                ...chunk,
                contentHash: "0".repeat(64),
            })),
        }),
        error: /chunk does not cover its source exactly/,
    },
    {
        name: "duplicate source chunks",
        change: (context) => ({
            ...context,
            includedChunks: [
                ...context.includedChunks,
                ...context.includedChunks,
            ],
        }),
        error: /duplicates source chunks/,
    },
    {
        name: "byte coverage",
        change: (context) => ({
            ...context,
            byteCoverage: { ...context.byteCoverage, complete: false },
        }),
        error: /byte coverage does not match/,
    },
    {
        name: "capability assessment",
        change: (context) => ({
            ...context,
            capability: { ...context.capability, admitted: false },
        }),
        error: /capability assessment does not match/,
    },
];

test.each(contextTampering)(
    "rehashing cannot conceal invalid context $name",
    ({ change, error }) => {
        const plan = createMecePlan(createInput(), binding, customOptions());
        const tampered = rehashPlan({
            ...plan,
            contextPlans: plan.contextPlans.map((context) =>
                rebindContext(change(context)),
            ),
        });
        expect(() => assertPlanIntegrity(tampered)).toThrow(error);
    },
);

test("rehashing cannot conceal an unclassified source", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const { hash: _hash, ...manifest } = plan.sourceManifest;
    const sourceBody = {
        ...manifest,
        expectedSources: [...manifest.expectedSources, "src/missing.ts"],
    };
    const tampered = rehashPlan({
        ...plan,
        sourceManifest: { ...sourceBody, hash: hashJson(sourceBody) },
    });
    expect(() => assertPlanIntegrity(tampered)).toThrow(
        /source classifications/,
    );
});

test("rehashing cannot conceal changed request admission or question contents", () => {
    const plan = createMecePlan(createInput(), binding, customOptions());
    const request = firstRequest(plan);
    const { plannedRequestHash: _hash, ...body } = request;
    const changes = [
        { ...body, admitted: false },
        { ...body, request: { ...body.request, state: "forged state" } },
    ];
    const errors = [
        /admission does not match/,
        /content does not match its recorded hashes/,
    ];
    for (const [index, changed] of changes.entries()) {
        const tampered = rehashPlan({
            ...plan,
            requests: [{ ...changed, plannedRequestHash: hashJson(changed) }],
        });
        expect(() => assertPlanIntegrity(tampered)).toThrow(errors[index]);
    }
});
