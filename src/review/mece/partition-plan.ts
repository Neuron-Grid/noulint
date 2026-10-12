import { compareStrings, hashJson } from "@/src/review/audit/value.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import type { ContextPlan } from "@/src/review/context-plan.ts";
import {
    extractSourceDependencies,
    type SourceDependency,
} from "@/src/review/dependencies.ts";
import {
    type CoverageSource,
    type PartitionSource,
    packSourcePartitions,
    type SourceSlice,
    verifyPartitionCoverage,
} from "@/src/review/partition.ts";
import {
    type AuditContextAnchor,
    type AuditContextPolicy,
    type AuditRuleDefinition,
    contextPolicyFor,
} from "@/src/review/rules.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneQuestion,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";
import { sortedUnique } from "./identifiers.ts";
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
} from "./partition-content.ts";
import {
    type ContextDependencyCoverage,
    dependenciesWithin,
    dependencyCoverageFor,
} from "./partition-dependencies.ts";
import type { SourceManifest } from "./source-manifest.ts";

/** Budget reasons that a smaller line-aligned context can resolve; other admission failures cannot. */
export const PARTITIONABLE_BUDGET_REASONS: readonly string[] = [
    "body-limit",
    "input-byte-budget",
    "state-plus-longest-question-budget",
];

/** Explicit fail-closed reasons when partitioning cannot produce an admissible plan. */
export const PARTITION_FAILURE_REASONS = {
    base: "context-partition-base-exceeds-budget",
    unit: "context-partition-unit-exceeds-budget",
} as const;

export type ContextPartitionChunk = {
    id: string;
    sourceId: string;
    path: string | null;
    startByte: number;
    endByte: number;
    byteLength: number;
    /** 1-based first line, or 0 for an empty source. */
    startLine: number;
    /** 1-based inclusive last line, or 0 for an empty source. */
    endLine: number;
    contentHash: string;
};

export type ContextPartition = {
    id: string;
    index: number;
    chunks: readonly ContextPartitionChunk[];
    stateHash: string;
};

export type ContextPartitionAssignment = {
    obligationId: string;
    partitionIds: readonly string[];
};

type RuleContext = Pick<
    AuditRuleDefinition,
    "contextPolicy" | "contextAnchors"
>;

export type ContextPartitionCoverage = {
    sourceId: string;
    mode: "partitioned" | "pinned";
    byteLength: number;
    contentHash: string;
    chunkIds: readonly string[];
};

/**
 * Delivery of one or more ContextPlans that share the same required context.
 * `whole-context` sends the original ContextPlan state unchanged. `source-unit-packing`
 * sends line-aligned partitions that cover each partitioned source byte exactly once.
 */
export type ContextPartitionPlan = {
    id: string;
    method: "whole-context" | "source-unit-packing";
    evaluationScope: "whole-context" | "partition-local";
    contextPolicy: AuditContextPolicy;
    scopeId: string;
    contextPlanIds: readonly string[];
    obligationIds: readonly string[];
    sizingQuestionIds: readonly string[];
    coverage: readonly ContextPartitionCoverage[];
    dependencies: ContextDependencyCoverage;
    /** Anchored obligations and the partitions holding their anchors; others use every partition. */
    assignments: readonly ContextPartitionAssignment[];
    partitions: readonly ContextPartition[];
    admitted: boolean;
    reasons: readonly string[];
};

export type PlannedContextPartitions = {
    plan: ContextPartitionPlan;
    contexts: readonly ContextPlan[];
    /** Request state for each partition, aligned by partition index. */
    states: readonly SystemOneRequest["state"][];
};

type QuestionEntry = readonly [string, SystemOneQuestion];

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

/**
 * Assigns each anchored obligation to the partitions whose chunks contain an
 * anchored line. If no partition holds an anchor (for example, a deleted file
 * visible only in a pinned diff), the obligation is asked in every partition.
 */
export const assignmentsFor = (
    contexts: readonly Pick<ContextPlan, "obligationId" | "ruleId">[],
    partitions: readonly Pick<ContextPartition, "id" | "chunks">[],
    ruleFor: (ruleId: string) => RuleContext,
): ContextPartitionAssignment[] =>
    contexts
        .flatMap(({ obligationId, ruleId }) => {
            const anchors: readonly AuditContextAnchor[] =
                ruleFor(ruleId).contextAnchors ?? [];
            if (anchors.length === 0) return [];
            const holding = partitions
                .filter(({ chunks }) =>
                    anchors.some((anchor) =>
                        chunks.some(
                            (chunk) =>
                                chunk.path === anchor.path &&
                                chunk.byteLength > 0 &&
                                chunk.startLine <= anchor.endLine &&
                                anchor.startLine <= chunk.endLine,
                        ),
                    ),
                )
                .map(({ id }) => id);
            return [
                {
                    obligationId,
                    partitionIds:
                        holding.length > 0
                            ? holding
                            : partitions.map(({ id }) => id),
                },
            ];
        })
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        );

/** The partitions in which one obligation is asked. */
export const assignedPartitionIds = (
    partitionPlan: Pick<ContextPartitionPlan, "assignments" | "partitions">,
    obligationId: string,
) =>
    partitionPlan.assignments.find(
        (assignment) => assignment.obligationId === obligationId,
    )?.partitionIds ?? partitionPlan.partitions.map(({ id }) => id);

const questionEntry = (contextPlan: ContextPlan): QuestionEntry => {
    const question = contextPlan.request.questions[contextPlan.questionId];
    if (question === undefined)
        throw new Error(`MECE question ${contextPlan.questionId} is missing.`);
    return [contextPlan.questionId, question];
};

const fitsWith = (
    state: SystemOneRequest["state"],
    questions: readonly QuestionEntry[],
    binding: SystemOneProviderModelBinding,
) =>
    questions.every(
        ([id, question]) =>
            assessSystemOneRequestBudget(
                { state, questions: { [id]: question } },
                binding,
            ).admitted,
    );

/**
 * Selects the questions with the largest per-question budget contribution.
 * Each budget metric is state size plus a question-only term, so these questions
 * bound every other single-question request against the same partition state.
 */
const sizingQuestions = (
    contexts: readonly ContextPlan[],
    baseState: SystemOneRequest["state"],
    binding: SystemOneProviderModelBinding,
) => {
    const assessed = contexts.map((contextPlan) => {
        const entry = questionEntry(contextPlan);
        const budget = assessSystemOneRequestBudget(
            { state: baseState, questions: { [entry[0]]: entry[1] } },
            binding,
        );
        return { entry, budget };
    });
    const largest = (
        metric: (budget: (typeof assessed)[number]["budget"]) => number,
    ) =>
        assessed.reduce((best, item) =>
            metric(item.budget) > metric(best.budget) ||
            (metric(item.budget) === metric(best.budget) &&
                compareStrings(item.entry[0], best.entry[0]) < 0)
                ? item
                : best,
        ).entry;
    const selected = [
        largest(({ inputBytes }) => inputBytes),
        largest(({ requestBytes }) => requestBytes),
        largest(
            ({ statePlusLongestQuestionBytes }) =>
                statePlusLongestQuestionBytes,
        ),
    ];
    return [
        ...new Map(selected.map((entry) => [entry[0], entry])).values(),
    ].toSorted(([left], [right]) => compareStrings(left, right));
};

const isPartitionable = (
    contextPlan: ContextPlan,
    policy: AuditContextPolicy,
) =>
    policy === "source-partitions" &&
    !contextPlan.capability.admitted &&
    contextPlan.missingSources.length === 0 &&
    contextPlan.dependencyRelations.length === 0 &&
    contextPlan.byteCoverage.complete &&
    contextPlan.capability.reasons.length > 0 &&
    contextPlan.capability.reasons.every((reason) =>
        PARTITIONABLE_BUDGET_REASONS.includes(reason),
    );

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
    policy: AuditContextPolicy,
    reasons: readonly string[],
    sourceManifest: SourceManifest,
    contents: ReadonlyMap<string, string>,
    dependencies: readonly SourceDependency[],
    ruleFor: (ruleId: string) => RuleContext,
): PlannedContextPartitions => {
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
    input: ReviewInput,
    contexts: readonly ContextPlan[],
    sizing: readonly QuestionEntry[],
    packed: readonly (readonly SourceSlice[])[],
    sourceManifest: SourceManifest,
    contents: ReadonlyMap<string, string>,
    binding: SystemOneProviderModelBinding,
    detailFocusPolicy: string | undefined,
    dependencies: readonly SourceDependency[],
    ruleFor: (ruleId: string) => RuleContext,
): PlannedContextPartitions => {
    const { first, obligationIds, contextPlanIds } =
        contextPlanIdentity(contexts);
    const pinnedSourceIds = first.sourceIds.filter((id) => id === "diff");
    // Packing order follows dependency groups; states use canonical source order.
    const partitions = packed.map(sortSlices);
    const states = partitions.map((slices) =>
        buildPartitionState(input, slices, detailFocusPolicy),
    );
    const plannedPartitions = partitions.map((slices, index) => {
        const chunks = sortChunks([
            ...pinnedSourceIds.map((sourceId) =>
                wholeChunk(contents, sourceId),
            ),
            ...slices.map(chunkFromSlice),
        ]);
        const state = states[index];
        if (state === undefined)
            throw new Error("Context partition state is missing.");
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

/** Everything one group's planning reads, shared by every delivery group of a plan. */
type PartitionPlanning = {
    input: ReviewInput;
    contents: ReadonlyMap<string, string>;
    dependencies: readonly SourceDependency[];
    sourceManifest: SourceManifest;
    binding: SystemOneProviderModelBinding;
    detailFocusPolicy: string | undefined;
    ruleFor: (ruleId: string) => RuleContext;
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
        const delivery = contextPlan.capability.admitted
            ? { kind: "admitted" }
            : isPartitionable(contextPlan, policy)
              ? { kind: "partitionable" }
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
) =>
    wholeContextPlan(
        contexts,
        policy,
        reasons,
        planning.sourceManifest,
        planning.contents,
        planning.dependencies,
        planning.ruleFor,
    );

/**
 * Packs the sources of contexts that fit an empty partition into line-aligned
 * partitions sized by their largest questions. A unit that cannot fit any
 * partition leaves the group as one inadmissible whole context.
 */
const packedGroupPlan = (
    group: readonly ContextPlan[],
    feasible: readonly ContextPlan[],
    planning: PartitionPlanning,
    policy: AuditContextPolicy,
    partitionedSources: readonly PartitionSource[],
    baseState: SystemOneRequest["state"],
) => {
    const { first } = contextPlanIdentity(feasible);
    const sizing = sizingQuestions(feasible, baseState, planning.binding);
    const related = dependenciesWithin(planning.dependencies, first.sourceIds);
    const packing = packSourcePartitions(
        partitionedSources,
        (slices) =>
            fitsWith(
                buildPartitionState(
                    planning.input,
                    slices,
                    planning.detailFocusPolicy,
                ),
                sizing,
                planning.binding,
            ),
        related.map(({ from, to }) => [`file:${from}`, `file:${to}`]),
    );
    return packing.status === "packed"
        ? sourcePartitionPlan(
              planning.input,
              feasible,
              sizing,
              packing.partitions,
              planning.sourceManifest,
              planning.contents,
              planning.binding,
              planning.detailFocusPolicy,
              related,
              planning.ruleFor,
          )
        : wholeGroupPlan(
              feasible,
              planning,
              policy,
              groupReasons(group, [PARTITION_FAILURE_REASONS.unit]),
          );
};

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
    const partitionedSources: PartitionSource[] = first.sourceIds
        .filter((sourceId) => sourceId !== "diff")
        .map((sourceId) => ({
            id: sourceId,
            path: pathOf(sourceId),
            content: contentOf(planning.contents, sourceId),
        }));
    const baseState = buildPartitionState(
        planning.input,
        [],
        planning.detailFocusPolicy,
    );
    const feasible = group.filter(
        (contextPlan) =>
            partitionedSources.length > 0 &&
            fitsWith(baseState, [questionEntry(contextPlan)], planning.binding),
    );
    const infeasible = group.filter(
        (contextPlan) => !feasible.includes(contextPlan),
    );
    return [
        ...(infeasible.length > 0
            ? [
                  wholeGroupPlan(
                      infeasible,
                      planning,
                      policy,
                      groupReasons(group, [PARTITION_FAILURE_REASONS.base]),
                  ),
              ]
            : []),
        ...(feasible.length > 0
            ? [
                  packedGroupPlan(
                      group,
                      feasible,
                      planning,
                      policy,
                      partitionedSources,
                      baseState,
                  ),
              ]
            : []),
    ];
};

/**
 * Plans the provider-neutral delivery of every ContextPlan. Contexts that fit
 * are sent whole and unchanged. A `source-partitions` context that fails only on
 * budget is packed into line-aligned partitions sized by the binding's
 * capability manifest. Anything else stays whole and fails admission explicitly.
 * @param input Immutable review input that supplies source bytes.
 * @param contextPlans Original full-context plans, one per obligation.
 * @param ruleFor Resolves each rule's context policy and anchors.
 * @param sourceManifest Snapshot identities used as the coverage universe.
 * @param binding Selected provider/model binding whose limits size partitions.
 * @param options Detail policy carried into every partition state.
 */
export const planContextPartitions = (
    input: ReviewInput,
    contextPlans: readonly ContextPlan[],
    ruleFor: (ruleId: string) => RuleContext,
    sourceManifest: SourceManifest,
    binding: SystemOneProviderModelBinding,
    options: { detailFocusPolicy?: string } = {},
): PlannedContextPartitions[] => {
    const planning: PartitionPlanning = {
        input,
        contents: sourceContents(input),
        dependencies: extractSourceDependencies(input.sourceContext),
        sourceManifest,
        binding,
        detailFocusPolicy: options.detailFocusPolicy,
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
} from "./partition-content.ts";
export {
    type ContextDependencyCoverage,
    dependenciesWithin,
    dependencyCoverageFor,
} from "./partition-dependencies.ts";
