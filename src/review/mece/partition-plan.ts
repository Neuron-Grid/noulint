import { compareStrings, hash, hashJson } from "@/src/review/audit/value.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import type { ContextPlan } from "@/src/review/context-plan.ts";
import {
    DEPENDENCY_EXTRACTION_METHOD,
    extractSourceDependencies,
    type SourceDependency,
} from "@/src/review/dependencies.ts";
import { physicalLines } from "@/src/review/lines.ts";
import {
    type CoverageSource,
    chunkIdFor,
    type PartitionSource,
    packSourcePartitions,
    type SourceSlice,
    sliceSourceBytes,
    verifyPartitionCoverage,
} from "@/src/review/partition.ts";
import { hashSystemOneRequest } from "@/src/review/providers/system-one/foundation.ts";
import {
    type AuditContextAnchor,
    type AuditContextPolicy,
    type AuditRuleDefinition,
    contextPolicyFor,
} from "@/src/review/rules.ts";
import { buildReviewState } from "@/src/review/state.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneQuestion,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";
import { sortedUnique } from "./identifiers.ts";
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

/**
 * Static module dependencies between the plan's files. `colocated` means some
 * partition holds chunks of both files; split dependencies are not evaluated together.
 */
export type ContextDependencyCoverage = {
    method: typeof DEPENDENCY_EXTRACTION_METHOD;
    edges: readonly { from: string; to: string; colocated: boolean }[];
    splitCount: number;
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

const sourceContents = (input: ReviewInput) => {
    const contents = new Map<string, string>();
    if (input.source !== "project") contents.set("diff", input.diff);
    for (const file of input.sourceContext)
        contents.set(`file:${file.path}`, file.content);
    return contents;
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

const contentOf = (contents: ReadonlyMap<string, string>, sourceId: string) => {
    const content = contents.get(sourceId);
    if (content === undefined)
        throw new Error(`Context partition source ${sourceId} is unavailable.`);
    return content;
};

export const pathOf = (sourceId: string) =>
    sourceId.startsWith("file:") ? sourceId.slice("file:".length) : null;

const lineSpan = (content: string, startByte: number, endByte: number) => {
    const linesBefore = physicalLines(
        sliceSourceBytes(content, 0, startByte),
    ).length;
    const lines = physicalLines(
        sliceSourceBytes(content, startByte, endByte),
    ).length;
    return {
        startLine: lines === 0 ? 0 : linesBefore + 1,
        endLine: lines === 0 ? 0 : linesBefore + lines,
    };
};

const wholeChunk = (
    contents: ReadonlyMap<string, string>,
    sourceId: string,
): ContextPartitionChunk => {
    const content = contentOf(contents, sourceId);
    const byteLength = Buffer.byteLength(content, "utf8");
    return {
        id: chunkIdFor(sourceId, 0, byteLength),
        sourceId,
        path: pathOf(sourceId),
        startByte: 0,
        endByte: byteLength,
        byteLength,
        ...lineSpan(content, 0, byteLength),
        contentHash: hash(content),
    };
};

const chunkFromSlice = (slice: SourceSlice): ContextPartitionChunk => ({
    id: chunkIdFor(slice.sourceId, slice.startByte, slice.endByte),
    sourceId: slice.sourceId,
    path: slice.path,
    startByte: slice.startByte,
    endByte: slice.endByte,
    byteLength: slice.endByte - slice.startByte,
    startLine: slice.startLine,
    endLine: slice.endLine,
    contentHash: hash(slice.content),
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

/** Restricts snapshot dependencies to the files a plan delivers. */
export const dependenciesWithin = (
    dependencies: readonly SourceDependency[],
    sourceIds: readonly string[],
) =>
    dependencies.filter(
        ({ from, to }) =>
            sourceIds.includes(`file:${from}`) &&
            sourceIds.includes(`file:${to}`),
    );

/** Marks each dependency as co-located when one partition holds chunks of both files. */
export const dependencyCoverageFor = (
    dependencies: readonly SourceDependency[],
    partitions: readonly { chunks: readonly { path: string | null }[] }[],
): ContextDependencyCoverage => {
    const partitionsOf = (path: string) =>
        partitions.flatMap(({ chunks }, index) =>
            chunks.some((chunk) => chunk.path === path) ? [index] : [],
        );
    const edges = dependencies.map(({ from, to }) => {
        const withFrom = new Set(partitionsOf(from));
        return {
            from,
            to,
            colocated: partitionsOf(to).some((index) => withFrom.has(index)),
        };
    });
    return {
        method: DEPENDENCY_EXTRACTION_METHOD,
        edges,
        splitCount: edges.filter(({ colocated }) => !colocated).length,
    };
};

const sortSlices = (slices: readonly SourceSlice[]) =>
    slices.toSorted(
        (left, right) =>
            compareStrings(left.sourceId, right.sourceId) ||
            left.startByte - right.startByte,
    );

export const sortChunks = (chunks: readonly ContextPartitionChunk[]) =>
    chunks.toSorted(
        (left, right) =>
            compareStrings(left.sourceId, right.sourceId) ||
            left.startByte - right.startByte,
    );

/**
 * Builds the evaluation state for one partition from file slices only. A change
 * diff is pinned: the state builder always supplies the complete diff.
 * @param input Immutable review input whose sources the slices reference.
 * @param slices Ordered file slices, at most one per file.
 * @param detailFocusPolicy Optional detail policy carried by the plan options.
 */
export const buildPartitionState = (
    input: ReviewInput,
    slices: readonly SourceSlice[],
    detailFocusPolicy?: string,
) => {
    const sourceContext = slices.map((slice) => {
        if (slice.path === null)
            throw new Error("Only file sources can be partitioned.");
        const whole =
            slice.startByte === 0 && slice.endByte === slice.sourceByteLength;
        return {
            path: slice.path,
            content: slice.content,
            truncated: false,
            ...(whole
                ? {}
                : {
                      segment: {
                          startLine: slice.startLine,
                          endLine: slice.endLine,
                          totalLines: slice.totalLines,
                      },
                  }),
        };
    });
    const paths = sourceContext.map(({ path }) => path);
    if (new Set(paths).size !== paths.length)
        throw new Error("A context partition repeats a source file.");
    const scopedInput: ReviewInput = {
        ...input,
        changedPaths: input.changedPaths.filter((path) => paths.includes(path)),
        reviewablePaths: paths,
        sourceContext,
        ...(input.unanchoredDiffPaths === undefined
            ? {}
            : {
                  unanchoredDiffPaths: input.unanchoredDiffPaths.filter(
                      (path) => paths.includes(path),
                  ),
              }),
    };
    return buildReviewState(
        scopedInput,
        { partitioned: true, contextPartition: true },
        detailFocusPolicy,
    );
};

/** Reconstructs a slice from recorded byte offsets so content checks do not trust the packer. */
const sliceFromChunk = (
    contents: ReadonlyMap<string, string>,
    chunk: ContextPartitionChunk,
): SourceSlice => {
    const source = contentOf(contents, chunk.sourceId);
    return {
        sourceId: chunk.sourceId,
        path: chunk.path,
        startByte: chunk.startByte,
        endByte: chunk.endByte,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        totalLines: physicalLines(source).length,
        sourceByteLength: Buffer.byteLength(source, "utf8"),
        content: sliceSourceBytes(source, chunk.startByte, chunk.endByte),
    };
};

const stateHashFor = (
    state: SystemOneRequest["state"],
    binding: SystemOneProviderModelBinding,
) => hashSystemOneRequest({ state, questions: {} }, binding.modelId).state;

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
    const contents = sourceContents(input);
    const dependencies = extractSourceDependencies(input.sourceContext);
    const policyForRule = (ruleId: string) => contextPolicyFor(ruleFor(ruleId));
    const groups = new Map<string, ContextPlan[]>();
    for (const contextPlan of contextPlans) {
        const policy = policyForRule(contextPlan.ruleId);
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
        .flatMap(([, group]) => {
            const { first } = contextPlanIdentity(group);
            const policy = policyForRule(first.ruleId);
            const unionReasons = (extra: readonly string[]) =>
                sortedUnique([
                    ...group.flatMap(({ capability }) => capability.reasons),
                    ...extra,
                ]);
            if (!isPartitionable(first, policy)) {
                return [
                    wholeContextPlan(
                        group,
                        policy,
                        unionReasons([]),
                        sourceManifest,
                        contents,
                        dependencies,
                        ruleFor,
                    ),
                ];
            }
            const partitionedSources: PartitionSource[] = first.sourceIds
                .filter((sourceId) => sourceId !== "diff")
                .map((sourceId) => ({
                    id: sourceId,
                    path: pathOf(sourceId),
                    content: contentOf(contents, sourceId),
                }));
            const baseState = buildPartitionState(
                input,
                [],
                options.detailFocusPolicy,
            );
            const feasible = group.filter(
                (contextPlan) =>
                    partitionedSources.length > 0 &&
                    fitsWith(baseState, [questionEntry(contextPlan)], binding),
            );
            const infeasible = group.filter(
                (contextPlan) => !feasible.includes(contextPlan),
            );
            const planned: PlannedContextPartitions[] = [];
            if (infeasible.length > 0) {
                planned.push(
                    wholeContextPlan(
                        infeasible,
                        policy,
                        unionReasons([PARTITION_FAILURE_REASONS.base]),
                        sourceManifest,
                        contents,
                        dependencies,
                        ruleFor,
                    ),
                );
            }
            if (feasible.length === 0) return planned;
            const sizing = sizingQuestions(feasible, baseState, binding);
            const related = dependenciesWithin(dependencies, first.sourceIds);
            const packing = packSourcePartitions(
                partitionedSources,
                (slices) =>
                    fitsWith(
                        buildPartitionState(
                            input,
                            slices,
                            options.detailFocusPolicy,
                        ),
                        sizing,
                        binding,
                    ),
                related.map(({ from, to }) => [`file:${from}`, `file:${to}`]),
            );
            planned.push(
                packing.status === "packed"
                    ? sourcePartitionPlan(
                          input,
                          feasible,
                          sizing,
                          packing.partitions,
                          sourceManifest,
                          contents,
                          binding,
                          options.detailFocusPolicy,
                          related,
                          ruleFor,
                      )
                    : wholeContextPlan(
                          feasible,
                          policy,
                          unionReasons([PARTITION_FAILURE_REASONS.unit]),
                          sourceManifest,
                          contents,
                          dependencies,
                          ruleFor,
                      ),
            );
            return planned;
        });
};

/**
 * Re-derives every partition chunk and partitioned state from the immutable
 * input using only recorded byte offsets. Any mismatch fails plan creation.
 * @param partitionPlans Planned partition records.
 * @param input Immutable review input used to build the plan.
 * @param binding Binding whose model identity scopes request hashes.
 * @param detailFocusPolicy Detail policy carried by the plan options.
 */
export const assertPartitionContent = (
    partitionPlans: readonly ContextPartitionPlan[],
    input: ReviewInput,
    binding: SystemOneProviderModelBinding,
    detailFocusPolicy?: string,
) => {
    const contents = sourceContents(input);
    const dependencies = extractSourceDependencies(input.sourceContext);
    for (const partitionPlan of partitionPlans) {
        const expectedDependencies = dependenciesWithin(
            dependencies,
            partitionPlan.coverage.map(({ sourceId }) => sourceId),
        );
        if (
            hashJson(
                partitionPlan.dependencies.edges.map(({ from, to }) => ({
                    from,
                    to,
                })),
            ) !== hashJson(expectedDependencies)
        ) {
            throw new Error(
                `MECE partition plan ${partitionPlan.id} does not record the snapshot's dependencies.`,
            );
        }
        for (const partition of partitionPlan.partitions) {
            const slices = partition.chunks.map((chunk) => {
                const slice = sliceFromChunk(contents, chunk);
                const source = contentOf(contents, chunk.sourceId);
                const span = lineSpan(source, chunk.startByte, chunk.endByte);
                if (
                    hash(slice.content) !== chunk.contentHash ||
                    span.startLine !== chunk.startLine ||
                    span.endLine !== chunk.endLine
                ) {
                    throw new Error(
                        `MECE partition chunk ${chunk.id} does not match the snapshot content.`,
                    );
                }
                return slice;
            });
            if (partitionPlan.method !== "source-unit-packing") continue;
            const state = buildPartitionState(
                input,
                slices.filter(({ sourceId }) => sourceId !== "diff"),
                detailFocusPolicy,
            );
            if (stateHashFor(state, binding) !== partition.stateHash) {
                throw new Error(
                    `MECE partition ${partition.id} state does not match its chunks.`,
                );
            }
        }
    }
};
