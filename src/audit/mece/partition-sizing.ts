import type { AuditContextPolicy } from "@/src/audit/audit-rules.ts";
import { assessSystemOneRequestBudget } from "@/src/audit/capabilities.ts";
import type { ContextPlan } from "@/src/audit/context-plan.ts";
import { compareStrings } from "@/src/audit/coverage/value.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneQuestion,
    SystemOneRequest,
} from "@/src/audit/system-one/model.ts";

/** Budget reasons that a smaller line-aligned context can resolve; other admission failures cannot. */
export const PARTITIONABLE_BUDGET_REASONS: readonly string[] = [
    "body-limit",
    "input-byte-budget",
    "state-plus-longest-question-budget",
];

/** A packing target for a serialized request, not an admission limit. */
export const SOFT_PARTITION_TARGET_REQUEST_BYTES = 24_000;

export type QuestionEntry = readonly [string, SystemOneQuestion];

export const questionEntry = (contextPlan: ContextPlan): QuestionEntry => {
    const question = contextPlan.request.questions[contextPlan.questionId];
    if (question === undefined)
        throw new Error(`MECE question ${contextPlan.questionId} is missing.`);
    return [contextPlan.questionId, question];
};

export const fitsWith = (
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

/** Checks a soft serialized request target while retaining hard admission checks. */
export const fitsWithinSoftPartitionTarget = (
    state: SystemOneRequest["state"],
    questions: readonly QuestionEntry[],
    binding: SystemOneProviderModelBinding,
    targetRequestBytes = SOFT_PARTITION_TARGET_REQUEST_BYTES,
) =>
    questions.every(([id, question]) => {
        const budget = assessSystemOneRequestBudget(
            { state, questions: { [id]: question } },
            binding,
        );
        return budget.admitted && budget.requestBytes <= targetRequestBytes;
    });

/** Checks all questions together against one soft target-sized request. */
export const requestFitsWithinSoftPartitionTarget = (
    state: SystemOneRequest["state"],
    questions: readonly QuestionEntry[],
    binding: SystemOneProviderModelBinding,
    targetRequestBytes = SOFT_PARTITION_TARGET_REQUEST_BYTES,
) => {
    const budget = assessSystemOneRequestBudget(
        { state, questions: Object.fromEntries(questions) },
        binding,
    );
    return budget.admitted && budget.requestBytes <= targetRequestBytes;
};

/**
 * Selects the questions with the largest per-question budget contribution.
 * Each budget metric is state size plus a question-only term, so these questions
 * bound every other single-question request against the same partition state.
 */
export const sizingQuestions = (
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

export const isPartitionable = (
    contextPlan: ContextPlan,
    policy: AuditContextPolicy,
    targetRequestBytes = SOFT_PARTITION_TARGET_REQUEST_BYTES,
) => {
    const completeContext =
        contextPlan.missingSources.length === 0 &&
        contextPlan.dependencyRelations.length === 0 &&
        contextPlan.byteCoverage.complete;
    if (
        policy !== "source-partitions" ||
        !completeContext ||
        targetRequestBytes <= 0
    ) {
        return false;
    }
    if (contextPlan.capability.admitted) {
        return (
            contextPlan.capability.reasons.length === 0 &&
            contextPlan.budget.requestBytes > targetRequestBytes
        );
    }
    return (
        contextPlan.capability.reasons.length > 0 &&
        contextPlan.capability.reasons.every((reason) =>
            PARTITIONABLE_BUDGET_REASONS.includes(reason),
        )
    );
};
