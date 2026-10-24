import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import {
    type ContextPlan,
    createContextPlan,
} from "@/src/audit/context-plan.ts";
import { compareStrings, hashJson } from "@/src/audit/coverage/value.ts";
import { deepFreeze } from "@/src/audit/immutable.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import {
    createObligationSpecs,
    resolveRuleSources,
} from "@/src/audit/mece/obligations.ts";
import {
    assignedPartitionIds,
    planContextPartitions,
} from "@/src/audit/mece/partition-plan.ts";
import {
    type CreateMecePlanOptions,
    questionsAndRules,
} from "@/src/audit/mece/rule-manifest.ts";
import { buildSourceManifest } from "@/src/audit/mece/source-manifest.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneRequest,
    SystemOneUsageAttempt,
} from "@/src/audit/system-one/model.ts";
import { hashSystemOneRequest } from "@/src/audit/system-one-request.ts";

type DeepReadonly<T> = T extends SystemOneRequest
    ? Readonly<SystemOneRequest>
    : T extends SystemOneProviderModelBinding
      ? Readonly<SystemOneProviderModelBinding>
      : T extends SystemOneUsageAttempt
        ? Readonly<SystemOneUsageAttempt>
        : T extends readonly (infer Item)[]
          ? readonly DeepReadonly<Item>[]
          : T extends object
            ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
            : T;

type LoadedRules = ReturnType<typeof questionsAndRules>;
type ObligationSpec = ReturnType<typeof createObligationSpecs>[number];
type PlannedPartitions = ReturnType<typeof planContextPartitions>;

/** Records every loaded rule, the disabled ones with their reasons, and the manifest hash. */
const ruleManifestFor = (loaded: LoadedRules) => {
    const rules = loaded.rules.map((rule) => ({
        ...rule,
        definitionHash: hashJson(rule),
    }));
    const disabledRules = rules
        .filter(({ enabled }) => !enabled)
        .map((rule) => ({
            id: rule.id,
            version: rule.version,
            definitionHash: rule.definitionHash,
            exclusionReason: rule.exclusionReason,
        }));
    const loadedRuleIds = rules
        .filter(({ enabled }) => enabled)
        .map(({ id }) => id);
    const body = {
        expectedRuleIds: loaded.expectedRuleIds,
        loadedRuleIds,
        disabledRules,
        rules,
    };
    return { ...body, hash: hashJson(body) };
};

/** Versions and hashes the question of every enabled rule; a missing question throws. */
const questionDefinitionsFor = (loaded: LoadedRules) =>
    loaded.rules
        .filter(({ enabled }) => enabled)
        .map((rule) => {
            const question = loaded.questions[rule.questionId];
            if (question === undefined)
                throw new Error(`MECE question ${rule.questionId} is missing.`);
            return {
                id: rule.questionId,
                version: 1,
                hash: hashJson({ id: rule.questionId, version: 1, question }),
                parentRule: { id: rule.parentRuleId, version: rule.version },
            };
        })
        .toSorted((left, right) => compareStrings(left.id, right.id));

const obligationRecordsFor = (specs: readonly ObligationSpec[]) =>
    specs
        .map((obligation) => ({
            id: obligation.id,
            scopeId: obligation.scopeId,
            ruleId: obligation.rule.id,
            questionId: obligation.rule.questionId,
            ...(obligation.kind === "file"
                ? { filePath: obligation.filePath }
                : {}),
            ...(obligation.kind === "relation"
                ? { relationId: obligation.relation.id }
                : {}),
        }))
        .toSorted((left, right) => compareStrings(left.id, right.id));

/** Plans each obligation's required sources, question, and capability admission. */
const contextPlansFor = (
    input: ReviewInput,
    context: {
        readonly sourceManifest: ReturnType<typeof buildSourceManifest>;
        readonly specs: readonly ObligationSpec[];
        readonly loaded: LoadedRules;
        readonly binding: SystemOneProviderModelBinding;
        readonly options: CreateMecePlanOptions;
    },
) =>
    context.specs
        .map((obligation) => {
            const { sourceManifest, loaded, binding, options } = context;
            const sources = resolveRuleSources(
                input,
                sourceManifest,
                obligation.rule,
                {
                    ...(obligation.kind === "file"
                        ? { perFilePath: obligation.filePath }
                        : {}),
                    ...(obligation.kind === "relation"
                        ? { relation: obligation.relation }
                        : {}),
                },
            );
            const question = loaded.questions[obligation.rule.questionId];
            if (question === undefined)
                throw new Error(
                    `MECE question ${obligation.rule.questionId} is missing.`,
                );
            return createContextPlan(
                input,
                {
                    obligationId: obligation.id,
                    ruleId: obligation.rule.id,
                    questionId: obligation.rule.questionId,
                    scopeId: obligation.scopeId,
                    ...sources,
                    question,
                    partitioned: obligation.kind !== "global",
                },
                binding,
                {
                    ...(options.detailFocusPolicy === undefined
                        ? {}
                        : { detailFocusPolicy: options.detailFocusPolicy }),
                    experimentalOptIn: options.experimentalOptIn === true,
                },
            );
        })
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        );

/** Builds one request that asks each context's question against a shared state. */
const requestForContexts = (
    state: SystemOneRequest["state"],
    contexts: readonly ContextPlan[],
) => {
    const questionEntries = contexts.map((contextPlan) => {
        const question = contextPlan.request.questions[contextPlan.questionId];
        if (question === undefined) {
            throw new Error(
                `MECE question ${contextPlan.questionId} is missing.`,
            );
        }
        return [contextPlan.questionId, question] as const;
    });
    if (new Set(questionEntries.map(([id]) => id)).size !== contexts.length) {
        throw new Error("MECE request batch duplicates a question ID.");
    }
    const questions = Object.fromEntries(
        questionEntries.toSorted(([left], [right]) =>
            compareStrings(left, right),
        ),
    );
    return { state, questions } satisfies SystemOneRequest;
};

/**
 * Groups contexts, in order, into the fewest consecutive batches whose requests
 * fit the binding's question limit, request budget, and optional delivery target.
 * A single question may exceed the soft target; only admission can reject it.
 */
const batchContexts = (
    state: SystemOneRequest["state"],
    contexts: readonly ContextPlan[],
    binding: SystemOneProviderModelBinding,
    targetRequestBytes: number | undefined,
) => {
    const maxQuestions =
        binding.capabilities.maxQuestions ?? Number.MAX_SAFE_INTEGER;
    const batchSize =
        Number.isSafeInteger(maxQuestions) && maxQuestions > 0
            ? maxQuestions
            : 1;
    const fits = (candidate: readonly ContextPlan[]) => {
        const budget = assessSystemOneRequestBudget(
            requestForContexts(state, candidate),
            binding,
        );
        return (
            candidate.length <= batchSize &&
            budget.admitted &&
            (targetRequestBytes === undefined ||
                budget.requestBytes <= targetRequestBytes)
        );
    };
    /** The end of the batch starting at `start`: the first context that no longer fits with it. */
    const batchEnd = (start: number) => {
        const overflow = contexts.findIndex(
            (_contextPlan, index) =>
                index > start && !fits(contexts.slice(start, index + 1)),
        );
        return overflow === -1 ? contexts.length : overflow;
    };
    const batchesFrom = (start: number): (readonly ContextPlan[])[] => {
        if (start >= contexts.length) return [];
        const end = batchEnd(start);
        return [contexts.slice(start, end), ...batchesFrom(end)];
    };
    return batchesFrom(0);
};

type PartitionPlanning = PlannedPartitions[number];
type Partition = PartitionPlanning["plan"]["partitions"][number];

/** One budgeted request for a batch of contexts in one partition, with its admission decision. */
const plannedRequestFor = (
    planId: string,
    context: {
        readonly partitionPlan: PartitionPlanning["plan"];
        readonly partition: Partition;
        readonly request: SystemOneRequest;
        readonly batch: readonly ContextPlan[];
        readonly binding: SystemOneProviderModelBinding;
    },
) => {
    const { partitionPlan, partition, request, batch, binding } = context;
    const budget = assessSystemOneRequestBudget(request, binding);
    const reasons = new Set<string>([
        ...budget.reasons,
        ...partitionPlan.reasons,
    ]);
    const obligationIds = batch
        .map(({ obligationId }) => obligationId)
        .toSorted(compareStrings);
    const contextPlanIds = batch.map(({ id }) => id).toSorted(compareStrings);
    const id = `request:${hashJson({
        planId,
        partitionPlanId: partitionPlan.id,
        partitionId: partition.id,
        obligationIds,
        contextPlanIds,
    })}`;
    const base = {
        id,
        scopeId: partitionPlan.scopeId,
        partitionPlanId: partitionPlan.id,
        partitionId: partition.id,
        request,
        obligationIds,
        contextPlanIds,
        hashes: hashSystemOneRequest(request, binding.modelId),
        budget,
        admitted: reasons.size === 0,
        reasons: [...reasons].toSorted(compareStrings),
    };
    return { ...base, plannedRequestHash: hashJson(base) };
};

/** The requests for one partition: the obligations assigned to it, batched within budget. */
const partitionRequestsFor = (
    planId: string,
    { plan: partitionPlan, contexts, states }: PartitionPlanning,
    partition: Partition,
    binding: SystemOneProviderModelBinding,
) => {
    const state = states[partition.index];
    if (state === undefined)
        throw new Error("MECE partition state is missing.");
    const asked = contexts
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        )
        .filter(({ obligationId }) =>
            assignedPartitionIds(partitionPlan, obligationId).includes(
                partition.id,
            ),
        );
    return batchContexts(
        state,
        asked,
        binding,
        partitionPlan.targetRequestBytes,
    ).map((batch) =>
        plannedRequestFor(planId, {
            partitionPlan,
            partition,
            request: requestForContexts(state, batch),
            batch,
            binding,
        }),
    );
};

/** Plans the budgeted requests for every partition and the obligations asked in it. */
const plannedRequestsFor = (
    planId: string,
    partitionPlanning: PlannedPartitions,
    binding: SystemOneProviderModelBinding,
) =>
    partitionPlanning
        .flatMap((planning) =>
            planning.plan.partitions.flatMap((partition) =>
                partitionRequestsFor(planId, planning, partition, binding),
            ),
        )
        .toSorted((left, right) => compareStrings(left.id, right.id));

const partitionPlanningFor = (
    input: ReviewInput,
    context: {
        readonly contextPlans: readonly ContextPlan[];
        readonly sourceManifest: ReturnType<typeof buildSourceManifest>;
        readonly rules: LoadedRules["rules"];
        readonly binding: SystemOneProviderModelBinding;
        readonly options: CreateMecePlanOptions;
    },
) => {
    const ruleById = new Map(context.rules.map((rule) => [rule.id, rule]));
    return planContextPartitions(input, context.contextPlans, {
        ruleFor: (ruleId) => {
            const rule = ruleById.get(ruleId);
            if (rule === undefined)
                throw new Error(`MECE rule ${ruleId} is missing.`);
            return rule;
        },
        sourceManifest: context.sourceManifest,
        binding: context.binding,
        ...(context.options.detailFocusPolicy === undefined
            ? {}
            : { detailFocusPolicy: context.options.detailFocusPolicy }),
    });
};

/**
 * Creates immutable, exact-coverage obligations, context partition plans, and
 * budgeted requests for one review input. Every obligation is asked in every
 * partition of its partition plan; request admission is decided before HTTP.
 */
export const buildMecePlan = (
    input: ReviewInput,
    binding: SystemOneProviderModelBinding,
    options: CreateMecePlanOptions,
) => {
    const sourceManifest = buildSourceManifest(input);
    const loaded = questionsAndRules(input, options);
    const ruleManifest = ruleManifestFor(loaded);
    const questionDefinitions = questionDefinitionsFor(loaded);
    const questionManifestHash = hashJson(questionDefinitions);
    const planId = `mece:${hashJson({
        snapshotHash: sourceManifest.snapshotHash,
        ruleManifestHash: ruleManifest.hash,
        questionManifestHash,
    })}`;
    const obligationSpecs = createObligationSpecs(input, loaded.rules);
    const obligations = obligationRecordsFor(obligationSpecs);
    const contextPlans = contextPlansFor(input, {
        sourceManifest,
        specs: obligationSpecs,
        loaded,
        binding,
        options,
    });
    const partitionPlanning = partitionPlanningFor(input, {
        contextPlans,
        sourceManifest,
        rules: loaded.rules,
        binding,
        options,
    });
    const requests = plannedRequestsFor(planId, partitionPlanning, binding);
    const partitionPlans = partitionPlanning
        .map(({ plan: partitionPlan }) => partitionPlan)
        .toSorted((left, right) => compareStrings(left.id, right.id));

    if (obligations.length === 0)
        throw new Error("MECE plan has no enabled obligations.");
    const planBody = {
        version: 1 as const,
        id: planId,
        binding: structuredClone(binding),
        experimentalOptIn: options.experimentalOptIn === true,
        sourceManifest,
        snapshotHash: sourceManifest.snapshotHash,
        ruleManifest,
        ruleManifestHash: ruleManifest.hash,
        questionDefinitions,
        questionManifestHash,
        obligations,
        contextPlans,
        partitionPlans,
        requests,
    };
    return deepFreeze({
        ...planBody,
        planHash: hashJson(planBody),
    });
};

export type MecePlan = DeepReadonly<ReturnType<typeof buildMecePlan>>;
export type MecePlannedRequest = MecePlan["requests"][number];
