import { compareStrings } from "@/src/review/audit/value.ts";
import type { AuditContextPolicy } from "@/src/review/audit-rules.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import type { ContextPlan } from "@/src/review/context-plan.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneQuestion,
    SystemOneRequest,
} from "@/src/type/review/system-one.ts";

/** Budget reasons that a smaller line-aligned context can resolve; other admission failures cannot. */
export const PARTITIONABLE_BUDGET_REASONS: readonly string[] = [
    "body-limit",
    "input-byte-budget",
    "state-plus-longest-question-budget",
];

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
