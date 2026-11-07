import { contextPolicyFor } from "@/src/audit/audit-rules.ts";
import { compareStrings, hashJson } from "@/src/audit/coverage/value.ts";
import { exactSet, sortedUnique } from "@/src/audit/mece/identifiers.ts";
import type {
    ContextPartition,
    ContextPartitionPlan,
} from "@/src/audit/mece/partition-model.ts";
import {
    assignmentsFor,
    coverageSourcesFor,
    dependencyCoverageFor,
    PARTITION_FAILURE_REASONS,
    PARTITIONABLE_BUDGET_REASONS,
    partitionIdFor,
    pathOf,
    sortChunks,
} from "@/src/audit/mece/partition-plan.ts";
import { SOFT_PARTITION_TARGET_REQUEST_BYTES } from "@/src/audit/mece/partition-sizing.ts";
import type { MecePlan } from "@/src/audit/mece/plan.ts";
import { verifyPartitionCoverage } from "@/src/audit/partition.ts";

type ContextPlan = MecePlan["contextPlans"][number];

export type LocatedPartition = {
    partitionPlan: ContextPartitionPlan;
    partition: ContextPartition;
};

const failureReasons: readonly string[] = Object.values(
    PARTITION_FAILURE_REASONS,
);

const sameContext = (left: ContextPlan, right: ContextPlan) =>
    left.scopeId === right.scopeId &&
    left.stateHash === right.stateHash &&
    hashJson(left.sourceIds) === hashJson(right.sourceIds) &&
    hashJson(left.missingSources) === hashJson(right.missingSources) &&
    hashJson(left.dependencyRelations) === hashJson(right.dependencyRelations);

const isBudgetOnlyFailure = (contextPlan: ContextPlan) =>
    !contextPlan.capability.admitted &&
    contextPlan.capability.reasons.length > 0 &&
    contextPlan.capability.reasons.every((reason) =>
        PARTITIONABLE_BUDGET_REASONS.includes(reason),
    ) &&
    contextPlan.missingSources.length === 0 &&
    contextPlan.dependencyRelations.length === 0 &&
    contextPlan.byteCoverage.complete;

const isAdmittedTargetExceeded = (
    contextPlan: ContextPlan,
    targetRequestBytes: number,
) =>
    contextPlan.capability.admitted &&
    contextPlan.capability.reasons.length === 0 &&
    contextPlan.budget.admitted &&
    contextPlan.budget.reasons.length === 0 &&
    contextPlan.budget.requestBytes > targetRequestBytes &&
    contextPlan.missingSources.length === 0 &&
    contextPlan.dependencyRelations.length === 0 &&
    contextPlan.byteCoverage.complete;

const validTargetRequestBytes = (partitionPlan: ContextPartitionPlan) =>
    partitionPlan.targetRequestBytes === undefined ||
    (partitionPlan.contextPolicy === "source-partitions" &&
        partitionPlan.targetRequestBytes ===
            SOFT_PARTITION_TARGET_REQUEST_BYTES);

const assertPartitionShape = (
    partitionPlan: ContextPartitionPlan,
    partition: ContextPartition,
    index: number,
) => {
    if (
        partition.index !== index ||
        hashJson(partition.chunks) !== hashJson(sortChunks(partition.chunks)) ||
        partition.id !==
            partitionIdFor(
                partitionPlan.obligationIds,
                index,
                partition.chunks,
                partition.stateHash,
            )
    ) {
        throw new Error("MECE partition identity does not bind its contents.");
    }
    for (const chunk of partition.chunks) {
        if (
            chunk.path !== pathOf(chunk.sourceId) ||
            !Number.isSafeInteger(chunk.startLine) ||
            !Number.isSafeInteger(chunk.endLine) ||
            chunk.startLine < 0 ||
            chunk.endLine < chunk.startLine ||
            (chunk.byteLength > 0 && chunk.startLine < 1)
        ) {
            throw new Error(
                `MECE partition chunk ${chunk.id} has an invalid source location.`,
            );
        }
    }
};

const contextReasonsOf = (contexts: readonly ContextPlan[]) =>
    sortedUnique(contexts.flatMap(({ capability }) => capability.reasons));

/** A whole-context plan sends one ContextPlan unchanged; extra reasons only record partitioning failures. */
const assertWholeContextDelivery = (
    partitionPlan: ContextPartitionPlan,
    contexts: readonly ContextPlan[],
    first: ContextPlan,
) => {
    const contextReasons = contextReasonsOf(contexts);
    const partition = partitionPlan.partitions[0];
    const extraReasons = partitionPlan.reasons.filter(
        (reason) => !contextReasons.includes(reason),
    );
    const projectedChunks = sortChunks(partition?.chunks ?? []).map(
        ({ startLine: _startLine, endLine: _endLine, ...chunk }) => chunk,
    );
    const expectedChunks = first.includedChunks.toSorted((left, right) =>
        compareStrings(left.sourceId, right.sourceId),
    );
    if (
        partitionPlan.evaluationScope !== "whole-context" ||
        partitionPlan.partitions.length !== 1 ||
        partition === undefined ||
        partition.stateHash !== first.stateHash ||
        partitionPlan.sizingQuestionIds.length !== 0 ||
        hashJson(projectedChunks) !== hashJson(expectedChunks) ||
        !contextReasons.every((reason) =>
            partitionPlan.reasons.includes(reason),
        ) ||
        !extraReasons.every((reason) => failureReasons.includes(reason)) ||
        (extraReasons.length > 0 &&
            (partitionPlan.contextPolicy !== "source-partitions" ||
                !contexts.every(isBudgetOnlyFailure))) ||
        partitionPlan.admitted !== (partitionPlan.reasons.length === 0)
    ) {
        throw new Error(
            "MECE whole-context partition plan does not preserve its ContextPlan.",
        );
    }
};

/** A packed plan is admitted and justified only by budget-only failures of its contexts. */
const assertPackedDelivery = (
    partitionPlan: ContextPartitionPlan,
    contexts: readonly ContextPlan[],
) => {
    const questionIds = contexts.map(({ questionId }) => questionId);
    if (
        partitionPlan.method !== "source-unit-packing" ||
        partitionPlan.evaluationScope !== "partition-local" ||
        partitionPlan.contextPolicy !== "source-partitions" ||
        !partitionPlan.admitted ||
        partitionPlan.reasons.length !== 0 ||
        partitionPlan.partitions.length === 0 ||
        partitionPlan.sizingQuestionIds.length === 0 ||
        !partitionPlan.sizingQuestionIds.every((id) =>
            questionIds.includes(id),
        ) ||
        !contexts.every((contextPlan) =>
            partitionPlan.targetRequestBytes === undefined
                ? isBudgetOnlyFailure(contextPlan)
                : isBudgetOnlyFailure(contextPlan) ||
                  isAdmittedTargetExceeded(
                      contextPlan,
                      partitionPlan.targetRequestBytes,
                  ),
        )
    ) {
        throw new Error(
            "MECE source partition plan is not justified by its ContextPlans.",
        );
    }
};

/** Resolves each obligation's verified ContextPlan; an unknown obligation throws. */
const contextsOf = (
    partitionPlan: ContextPartitionPlan,
    contextByObligation: ReadonlyMap<string, ContextPlan>,
) =>
    partitionPlan.obligationIds.map((obligationId) => {
        const contextPlan = contextByObligation.get(obligationId);
        if (contextPlan === undefined)
            throw new Error(
                "MECE partition plan references an unknown obligation.",
            );
        return contextPlan;
    });

/** The plan must list its sorted obligations and context plans, which share one context and policy. */
const assertPlanMatchesContexts = (
    partitionPlan: ContextPartitionPlan,
    contexts: readonly ContextPlan[],
    ruleById: ReadonlyMap<string, MecePlan["ruleManifest"]["rules"][number]>,
) => {
    const first = contexts[0];
    if (
        first === undefined ||
        hashJson(partitionPlan.obligationIds) !==
            hashJson(partitionPlan.obligationIds.toSorted(compareStrings)) ||
        hashJson(partitionPlan.contextPlanIds) !==
            hashJson(contexts.map(({ id }) => id).toSorted(compareStrings)) ||
        partitionPlan.scopeId !== first.scopeId ||
        !contexts.every(
            (contextPlan) =>
                sameContext(contextPlan, first) &&
                ruleById.get(contextPlan.ruleId) !== undefined &&
                contextPolicyFor(ruleById.get(contextPlan.ruleId) ?? {}) ===
                    partitionPlan.contextPolicy,
        )
    ) {
        throw new Error(
            "MECE partition plan does not match its ContextPlans or rule policy.",
        );
    }
    return first;
};

/** The coverage record must equal the coverage proven from the plan's chunks. */
const assertCoverageRecord = (
    plan: MecePlan,
    partitionPlan: ContextPartitionPlan,
    first: ContextPlan,
) => {
    const pinned =
        partitionPlan.method === "source-unit-packing"
            ? first.sourceIds.filter((sourceId) => sourceId === "diff")
            : [];
    const coverage = verifyPartitionCoverage(
        coverageSourcesFor(plan.sourceManifest, first.sourceIds, pinned),
        partitionPlan.partitions.map(({ chunks }) => chunks),
    );
    if (hashJson(coverage) !== hashJson(partitionPlan.coverage)) {
        throw new Error(
            "MECE partition coverage record does not match its chunks.",
        );
    }
};

/** Dependency edges are sorted, unique, internal to the plan, and co-located as recorded. */
const assertDependencyRecord = (
    partitionPlan: ContextPartitionPlan,
    first: ContextPlan,
) => {
    const edges = partitionPlan.dependencies.edges.map(({ from, to }) => ({
        from,
        to,
    }));
    const edgeKeys = edges.map(({ from, to }) => `${from}\u0000${to}`);
    if (
        new Set(edgeKeys).size !== edgeKeys.length ||
        hashJson(edgeKeys) !== hashJson(edgeKeys.toSorted(compareStrings)) ||
        edges.some(
            ({ from, to }) =>
                from === to ||
                !first.sourceIds.includes(`file:${from}`) ||
                !first.sourceIds.includes(`file:${to}`),
        ) ||
        hashJson(partitionPlan.dependencies) !==
            hashJson(dependencyCoverageFor(edges, partitionPlan.partitions))
    ) {
        throw new Error(
            "MECE partition dependency record does not match its partitions.",
        );
    }
};

type PartitionPlanRecord = MecePlan["partitionPlans"][number];

/** One partition plan's identity, delivery, coverage, dependency, and assignment records. */
const assertPartitionPlan = (
    plan: MecePlan,
    partitionPlan: PartitionPlanRecord,
    contextByObligation: ReadonlyMap<string, ContextPlan>,
    ruleById: ReadonlyMap<string, MecePlan["ruleManifest"]["rules"][number]>,
) => {
    const { id, ...body } = partitionPlan;
    if (!validTargetRequestBytes(partitionPlan)) {
        throw new Error(
            "MECE partition plan has an invalid soft request target.",
        );
    }
    if (id !== `partition-plan:${hashJson(body)}`) {
        throw new Error("MECE partition plan ID does not bind its contents.");
    }
    const contexts = contextsOf(partitionPlan, contextByObligation);
    const first = assertPlanMatchesContexts(partitionPlan, contexts, ruleById);
    if (partitionPlan.method === "whole-context")
        assertWholeContextDelivery(partitionPlan, contexts, first);
    else assertPackedDelivery(partitionPlan, contexts);
    assertCoverageRecord(plan, partitionPlan, first);
    assertDependencyRecord(partitionPlan, first);
    const assignments = assignmentsFor(
        contexts,
        partitionPlan.partitions,
        (ruleId) => ruleById.get(ruleId) ?? {},
    );
    if (hashJson(assignments) !== hashJson(partitionPlan.assignments)) {
        throw new Error(
            "MECE partition assignments do not match their rule anchors.",
        );
    }
};

/**
 * Verifies, without source content, that every obligation has exactly one
 * partition plan, that each plan is justified by its ContextPlans and rule policy,
 * and that partition chunks cover the snapshot sources with no gap or overlap.
 * @param plan Immutable MECE plan.
 * @param contextByObligation Verified ContextPlans keyed by obligation ID.
 */
export const assertPartitionPlansIntegrity = (
    plan: MecePlan,
    contextByObligation: ReadonlyMap<string, ContextPlan>,
) => {
    const assigned = plan.partitionPlans.flatMap(
        ({ obligationIds }) => obligationIds,
    );
    if (assigned.length !== new Set(assigned).size) {
        throw new Error(
            "MECE obligation is assigned to more than one partition plan.",
        );
    }
    exactSet(
        plan.obligations.map(({ id }) => id),
        assigned,
        "partition-plan obligation IDs",
    );
    const ruleById = new Map(
        plan.ruleManifest.rules.map((rule) => [rule.id, rule]),
    );
    const located = new Map<string, LocatedPartition>();
    for (const partitionPlan of plan.partitionPlans) {
        assertPartitionPlan(plan, partitionPlan, contextByObligation, ruleById);
        partitionPlan.partitions.forEach((partition, index) => {
            assertPartitionShape(partitionPlan, partition, index);
            if (located.has(partition.id))
                throw new Error("MECE partition ID is duplicated.");
            located.set(partition.id, { partitionPlan, partition });
        });
    }
    return located;
};
