import type { AuditContextPolicy } from "@/src/audit/audit-rules.ts";
import {
    type AuditRuleDefinition,
    contextPolicyFor,
} from "@/src/audit/audit-rules.ts";
import type { ContextPlan } from "@/src/audit/context-plan.ts";
import { compareStrings, hashJson } from "@/src/audit/coverage/value.ts";
import {
    extractSourceDependencies,
    type SourceDependency,
} from "@/src/audit/dependencies.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { sortedUnique } from "@/src/audit/mece/identifiers.ts";
import { assignmentsFor } from "@/src/audit/mece/partition-assignments.ts";
import {
    buildPartitionState,
    chunkFromSlice,
    contentOf,
    pathOf,
    sortChunks,
    sortSlices,
    sourceContents,
    stateHashFor,
    wholeChunk,
} from "@/src/audit/mece/partition-content.ts";
import {
    dependenciesWithin,
    dependencyCoverageFor,
} from "@/src/audit/mece/partition-dependencies.ts";
import type {
    ContextPartition,
    ContextPartitionChunk,
    ContextPartitionPlan,
    PlannedContextPartitions,
} from "@/src/audit/mece/partition-model.ts";
import {
    fitsWith,
    fitsWithinSoftPartitionTarget,
    isPartitionable,
    type QuestionEntry,
    questionEntry,
    requestFitsWithinSoftPartitionTarget,
    SOFT_PARTITION_TARGET_REQUEST_BYTES,
    sizingQuestions,
} from "@/src/audit/mece/partition-sizing.ts";
import type { SourceManifest } from "@/src/audit/mece/source-manifest.ts";
import {
    type CoverageSource,
    type PartitionSource,
    packSourcePartitions,
    type SourceSlice,
    verifyPartitionCoverage,
} from "@/src/audit/partition.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";

export {
    assignedPartitionIds,
    assignmentsFor,
} from "@/src/audit/mece/partition-assignments.ts";
export { PARTITIONABLE_BUDGET_REASONS } from "@/src/audit/mece/partition-sizing.ts";

/** Explicit fail-closed reasons when partitioning cannot produce an admissible plan. */
export const PARTITION_FAILURE_REASONS = {
    base: "context-partition-base-exceeds-budget",
    unit: "context-partition-unit-exceeds-budget",
} as const;

type RuleContext = Pick<
    AuditRuleDefinition,
    "contextPolicy" | "contextAnchors"
>;

/** Everything delivery planning reads for one immutable review input. */
type PartitionPlanning = {
    readonly input: ReviewInput;
    readonly contents: ReadonlyMap<string, string>;
    readonly dependencies: readonly SourceDependency[];
    readonly sourceManifest: SourceManifest;
    readonly binding: SystemOneProviderModelBinding;
    readonly detailFocusPolicy: string | undefined;
    readonly ruleFor: (ruleId: string) => RuleContext;
};

/** Expected source identities come from the snapshot manifest, not from the packer. */
export const coverageSourcesFor = (
    sourceManifest: SourceManifest,
    sourceIds: readonly string[],
    pinnedSourceIds: readonly string[],
): CoverageSource[] =>
    sourceIds.map((sourceId) => {
        const source =
            sourceId === "diff"
                ? sourceManifest.diff
                : sourceManifest.actualSources.find(
                      ({ id }) => id === sourceId,
                  );
        if (source === null || source === undefined)
            throw new Error(
                `Context partition source ${sourceId} is not in the snapshot manifest.`,
            );
        return {
            id: sourceId,
            byteLength: source.byteLength,
            contentHash: source.contentHash,
            mode: pinnedSourceIds.includes(sourceId) ? "pinned" : "partitioned",
        };
    });

export const partitionIdFor = (
    obligationIds: readonly string[],
    index: number,
    chunks: readonly ContextPartitionChunk[],
    stateHash: string,
) => `partition:${hashJson({ obligationIds, index, chunks, stateHash })}`;

const finalizePlan = (
    body: Omit<ContextPartitionPlan, "id">,
): ContextPartitionPlan => ({
    id: `partition-plan:${hashJson(body)}`,
    ...body,
});

export const contextPlanIdentity = (contexts: readonly ContextPlan[]) => {
    const ordered = contexts.toSorted((left, right) =>
        compareStrings(left.obligationId, right.obligationId),
    );
    const first = ordered[0];
    if (first === undefined)
        throw new Error("Context partition group is empty.");
    return {
        first,
        obligationIds: ordered.map(({ obligationId }) => obligationId),
        contextPlanIds: ordered.map(({ id }) => id).toSorted(compareStrings),
    };
};

const wholeContextPlan = (
    contexts: readonly ContextPlan[],
    planning: PartitionPlanning,
    admission: {
        readonly policy: AuditContextPolicy;
        readonly reasons: readonly string[];
    },
): PlannedContextPartitions => {
    const { policy, reasons } = admission;
    const { sourceManifest, contents, dependencies, ruleFor } = planning;
    const { first, obligationIds, contextPlanIds } =
        contextPlanIdentity(contexts);
    const chunks = sortChunks(
        first.includedChunks.map(({ sourceId }) =>
            wholeChunk(contents, sourceId),
        ),
    );
    const coverage = verifyPartitionCoverage(
        coverageSourcesFor(sourceManifest, first.sourceIds, []),
        [chunks],
    );
    const partition = {
        id: partitionIdFor(obligationIds, 0, chunks, first.stateHash),
        index: 0,
        chunks,
        stateHash: first.stateHash,
    } satisfies ContextPartition;
    const plan = finalizePlan({
        method: "whole-context",
        evaluationScope: "whole-context",
        contextPolicy: policy,
        ...(policy === "source-partitions"
            ? { targetRequestBytes: SOFT_PARTITION_TARGET_REQUEST_BYTES }
            : {}),
        scopeId: first.scopeId,
        contextPlanIds,
        obligationIds,
        sizingQuestionIds: [],
        coverage,
        dependencies: dependencyCoverageFor(
            dependenciesWithin(dependencies, first.sourceIds),
            [{ chunks }],
        ),
        assignments: assignmentsFor(contexts, [partition], ruleFor),
        partitions: [partition],
        admitted: reasons.length === 0,
        reasons: sortedUnique(reasons),
    });
    return { plan, contexts, states: [first.request.state] };
};

const sourcePartitionPlan = (
    contexts: readonly ContextPlan[],
    sizing: readonly QuestionEntry[],
    packed: readonly (readonly SourceSlice[])[],
    planning: PartitionPlanning,
): PlannedContextPartitions => {
    const {
        input,
        contents,
        dependencies,
        sourceManifest,
        binding,
        detailFocusPolicy,
        ruleFor,
    } = planning;
    const { first, obligationIds, contextPlanIds } =
        contextPlanIdentity(contexts);
    const pinnedSourceIds = first.sourceIds.filter((id) => id === "diff");
    const partitions = packed.map(sortSlices);
    const states: SystemOneRequest["state"][] = [];
    const plannedPartitions = partitions.map((slices, index) => {
        const chunks = sortChunks([
            ...pinnedSourceIds.map((sourceId) =>
                wholeChunk(contents, sourceId),
            ),
            ...slices.map(chunkFromSlice),
        ]);
        const state = buildPartitionState(input, slices, detailFocusPolicy);
        states.push(state);
        const stateHash = stateHashFor(state, binding);
        return {
            id: partitionIdFor(obligationIds, index, chunks, stateHash),
            index,
            chunks,
            stateHash,
        } satisfies ContextPartition;
    });
    const coverage = verifyPartitionCoverage(
        coverageSourcesFor(sourceManifest, first.sourceIds, pinnedSourceIds),
        plannedPartitions.map(({ chunks }) => chunks),
    );
    const plan = finalizePlan({
        method: "source-unit-packing",
        evaluationScope: "partition-local",
        contextPolicy: "source-partitions",
        targetRequestBytes: SOFT_PARTITION_TARGET_REQUEST_BYTES,
        scopeId: first.scopeId,
        contextPlanIds,
        obligationIds,
        sizingQuestionIds: sizing.map(([id]) => id),
        coverage,
        dependencies: dependencyCoverageFor(dependencies, plannedPartitions),
        assignments: assignmentsFor(contexts, plannedPartitions, ruleFor),
        partitions: plannedPartitions,
        admitted: true,
        reasons: [],
    });
    return { plan, contexts, states };
};

const policyFor = (planning: PartitionPlanning, ruleId: string) =>
    contextPolicyFor(planning.ruleFor(ruleId));

/**
 * Groups contexts that share scope, state, sources, relations, policy, and
 * delivery, so each group can be delivered by one plan. Groups are ordered by key.
 */
const deliveryGroups = (
    contextPlans: readonly ContextPlan[],
    planning: PartitionPlanning,
) => {
    const groups = new Map<string, ContextPlan[]>();
    for (const contextPlan of contextPlans) {
        const policy = policyFor(planning, contextPlan.ruleId);
        const delivery = isPartitionable(
            contextPlan,
            policy,
            SOFT_PARTITION_TARGET_REQUEST_BYTES,
        )
            ? { kind: "partitionable" }
            : contextPlan.capability.admitted
              ? { kind: "admitted" }
              : {
                    kind: "inadmissible",
                    reasons: contextPlan.capability.reasons,
                };
        const key = hashJson({
            scopeId: contextPlan.scopeId,
            stateHash: contextPlan.stateHash,
            sourceIds: contextPlan.sourceIds,
            missingSources: contextPlan.missingSources,
            dependencyRelations: contextPlan.dependencyRelations,
            contextPolicy: policy,
            delivery,
        });
        groups.set(key, [...(groups.get(key) ?? []), contextPlan]);
    }
    return [...groups.entries()]
        .toSorted(([left], [right]) => compareStrings(left, right))
        .map(([, group]) => group);
};

/** Every capability reason of a delivery group, plus any partitioning failure. */
const groupReasons = (
    group: readonly ContextPlan[],
    extraReasons: readonly string[],
) =>
    sortedUnique([
        ...group.flatMap(({ capability }) => capability.reasons),
        ...extraReasons,
    ]);

const wholeGroupPlan = (
    contexts: readonly ContextPlan[],
    planning: PartitionPlanning,
    policy: AuditContextPolicy,
    reasons: readonly string[],
) => wholeContextPlan(contexts, planning, { policy, reasons });

const targetQuestionsForGroup = (
    contexts: readonly ContextPlan[],
    baseState: SystemOneRequest["state"],
    binding: SystemOneProviderModelBinding,
) => {
    const sizing = sizingQuestions(contexts, baseState, binding);
    const allQuestions = contexts.map(questionEntry);
    const allQuestionsFitTarget = requestFitsWithinSoftPartitionTarget(
        baseState,
        allQuestions,
        binding,
        SOFT_PARTITION_TARGET_REQUEST_BYTES,
    );
    return {
        sizing,
        targetQuestions: allQuestionsFitTarget ? allQuestions : sizing,
        softTargetFits: allQuestionsFitTarget
            ? requestFitsWithinSoftPartitionTarget
            : fitsWithinSoftPartitionTarget,
    };
};

const wholeFallbackPlans = (
    contexts: readonly ContextPlan[],
    planning: PartitionPlanning,
    policy: AuditContextPolicy,
    failureReason?: string,
) => {
    const admitted = contexts.filter(({ capability }) => capability.admitted);
    const notAdmitted = contexts.filter(
        ({ capability }) => !capability.admitted,
    );
    return [
        ...(admitted.length > 0
            ? [
                  wholeGroupPlan(
                      admitted,
                      planning,
                      policy,
                      groupReasons(admitted, []),
                  ),
              ]
            : []),
        ...(notAdmitted.length > 0
            ? [
                  wholeGroupPlan(
                      notAdmitted,
                      planning,
                      policy,
                      groupReasons(
                          notAdmitted,
                          failureReason === undefined ? [] : [failureReason],
                      ),
                  ),
              ]
            : []),
    ];
};

/**
 * Packs the sources of contexts that fit an empty hard-budget partition into
 * line-aligned partitions near the soft target. A unit that cannot fit any
 * hard-budget partition leaves the group as one inadmissible whole context.
 */
const packedGroupPlan = (packing: {
    readonly feasible: readonly ContextPlan[];
    readonly planning: PartitionPlanning;
    readonly policy: AuditContextPolicy;
    readonly partitionedSources: readonly PartitionSource[];
    readonly baseState: SystemOneRequest["state"];
}) => {
    const { feasible, planning, policy, partitionedSources, baseState } =
        packing;
    const { first } = contextPlanIdentity(feasible);
    const { sizing, targetQuestions, softTargetFits } = targetQuestionsForGroup(
        feasible,
        baseState,
        planning.binding,
    );
    const related = dependenciesWithin(planning.dependencies, first.sourceIds);
    const result = packSourcePartitions(
        partitionedSources,
        (slices) => {
            const state = buildPartitionState(
                planning.input,
                slices,
                planning.detailFocusPolicy,
            );
            const singleLine =
                slices.length === 1 &&
                slices[0]?.startLine === slices[0]?.endLine;
            const withinSoftTarget = softTargetFits(
                state,
                targetQuestions,
                planning.binding,
                SOFT_PARTITION_TARGET_REQUEST_BYTES,
            );
            return (
                fitsWith(state, sizing, planning.binding) &&
                (singleLine || withinSoftTarget)
            );
        },
        related.map(({ from, to }) => [`file:${from}`, `file:${to}`]),
    );
    return result.status === "packed"
        ? [
              sourcePartitionPlan(
                  feasible,
                  targetQuestions,
                  result.partitions,
                  {
                      ...planning,
                      dependencies: related,
                  },
              ),
          ]
        : wholeFallbackPlans(
              feasible,
              planning,
              policy,
              PARTITION_FAILURE_REASONS.unit,
          );
};

/** The file sources a partitioned group splits; a pinned diff is never partitioned. */
const partitionedSourcesFor = (
    contextPlan: ContextPlan,
    planning: PartitionPlanning,
): PartitionSource[] =>
    contextPlan.sourceIds
        .filter((sourceId) => sourceId !== "diff")
        .map((sourceId) => ({
            id: sourceId,
            path: pathOf(sourceId),
            content: contentOf(planning.contents, sourceId),
        }));

/**
 * Plans one delivery group. A group that is not partitionable stays whole.
 * Otherwise contexts whose question cannot fit even an empty partition stay
 * whole and inadmissible, and the rest are packed into partitions.
 */
const planDeliveryGroup = (
    group: readonly ContextPlan[],
    planning: PartitionPlanning,
): PlannedContextPartitions[] => {
    const { first } = contextPlanIdentity(group);
    const policy = policyFor(planning, first.ruleId);
    if (!isPartitionable(first, policy)) {
        return [
            wholeGroupPlan(group, planning, policy, groupReasons(group, [])),
        ];
    }
    const partitionedSources = partitionedSourcesFor(first, planning);
    if (partitionedSources.length === 0) {
        return wholeFallbackPlans(group, planning, policy);
    }
    const baseState = buildPartitionState(
        planning.input,
        [],
        planning.detailFocusPolicy,
    );
    const feasible = group.filter((contextPlan) =>
        fitsWith(baseState, [questionEntry(contextPlan)], planning.binding),
    );
    const infeasible = group.filter(
        (contextPlan) => !feasible.includes(contextPlan),
    );
    return [
        ...(infeasible.length > 0
            ? wholeFallbackPlans(
                  infeasible,
                  planning,
                  policy,
                  PARTITION_FAILURE_REASONS.base,
              )
            : []),
        ...(feasible.length > 0
            ? packedGroupPlan({
                  feasible,
                  planning,
                  policy,
                  partitionedSources,
                  baseState,
              })
            : []),
    ];
};

/**
 * Plans the provider-neutral delivery of every ContextPlan. Contexts under the
 * soft target are sent whole and unchanged. A `source-partitions` context that
 * exceeds the soft target or fails only on admission budgets is packed into
 * line-aligned partitions. Anything else stays whole and fails admission
 * explicitly.
 * @param input Immutable review input that supplies source bytes.
 * @param contextPlans Original full-context plans, one per obligation.
 * @param ruleFor Resolves each rule's context policy and anchors.
 * @param sourceManifest Snapshot identities used as the coverage universe.
 * @param binding Selected provider/model binding whose hard admission limits apply.
 * @param options Detail policy carried into every partition state.
 */
export const planContextPartitions = (
    input: ReviewInput,
    contextPlans: readonly ContextPlan[],
    options: {
        readonly ruleFor: (ruleId: string) => RuleContext;
        readonly sourceManifest: SourceManifest;
        readonly binding: SystemOneProviderModelBinding;
        readonly detailFocusPolicy?: string;
    },
): PlannedContextPartitions[] => {
    const { ruleFor, sourceManifest, binding, detailFocusPolicy } = options;
    const planning: PartitionPlanning = {
        input,
        contents: sourceContents(input),
        dependencies: extractSourceDependencies(input.sourceContext),
        sourceManifest,
        binding,
        detailFocusPolicy,
        ruleFor,
    };
    return deliveryGroups(contextPlans, planning).flatMap((group) =>
        planDeliveryGroup(group, planning),
    );
};

export {
    assertPartitionContent,
    buildPartitionState,
    pathOf,
    sortChunks,
} from "@/src/audit/mece/partition-content.ts";
export {
    dependenciesWithin,
    dependencyCoverageFor,
} from "@/src/audit/mece/partition-dependencies.ts";

export type {
    ContextPartition,
    ContextPartitionChunk,
    ContextPartitionPlan,
    PlannedContextPartitions,
} from "@/src/audit/mece/partition-model.ts";
