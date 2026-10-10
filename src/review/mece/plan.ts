import {
    compareStrings,
    deepFreeze,
    hashJson,
} from "@/src/review/audit-value.ts";
import { assessSystemOneRequestBudget } from "@/src/review/capabilities.ts";
import {
    type ContextPlan,
    createContextPlan,
} from "@/src/review/context-plan.ts";
import { hashSystemOneRequest } from "@/src/review/providers/system-one-foundation.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneRequest,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";
import { createObligationSpecs, resolveRuleSources } from "./obligations.ts";
import {
    type CreateMecePlanOptions,
    questionsAndRules,
} from "./rule-manifest.ts";
import { buildSourceManifest } from "./source-manifest.ts";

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

/** Creates immutable, exact-coverage obligations and budgeted requests for one review input. */
export const buildMecePlan = (
    input: ReviewInput,
    binding: SystemOneProviderModelBinding,
    options: CreateMecePlanOptions,
) => {
    const sourceManifest = buildSourceManifest(input);
    const loaded = questionsAndRules(input, options);
    const ruleManifestRules = loaded.rules.map((rule) => ({
        ...rule,
        definitionHash: hashJson(rule),
    }));
    const disabledRules = ruleManifestRules
        .filter(({ enabled }) => !enabled)
        .map((rule) => ({
            id: rule.id,
            version: rule.version,
            definitionHash: rule.definitionHash,
            exclusionReason: rule.exclusionReason,
        }));
    const loadedRuleIds = ruleManifestRules
        .filter(({ enabled }) => enabled)
        .map(({ id }) => id);
    const ruleManifestHash = hashJson({
        expectedRuleIds: loaded.expectedRuleIds,
        loadedRuleIds,
        disabledRules,
        rules: ruleManifestRules,
    });
    const questionDefinitions = loaded.rules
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
    const questionManifestHash = hashJson(questionDefinitions);
    const planId = `mece:${hashJson({
        snapshotHash: sourceManifest.snapshotHash,
        ruleManifestHash,
        questionManifestHash,
    })}`;
    const obligationSpecs = createObligationSpecs(input, loaded.rules);
    const obligations = obligationSpecs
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
    const contextPlans = obligationSpecs
        .map((obligation) => {
            const relation =
                obligation.kind === "relation"
                    ? obligation.relation
                    : undefined;
            const filePath =
                obligation.kind === "file" ? obligation.filePath : undefined;
            const sources = resolveRuleSources(
                input,
                sourceManifest,
                obligation.rule,
                filePath,
                relation,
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

    const contextsByRequestKey = new Map<string, ContextPlan[]>();
    for (const contextPlan of contextPlans) {
        const requestKey = hashJson({
            scopeId: contextPlan.scopeId,
            stateHash: contextPlan.stateHash,
            sourceIds: contextPlan.sourceIds,
            missingSources: contextPlan.missingSources,
            dependencyRelations: contextPlan.dependencyRelations,
            capability: contextPlan.capability,
        });
        const existing = contextsByRequestKey.get(requestKey) ?? [];
        existing.push(contextPlan);
        contextsByRequestKey.set(requestKey, existing);
    }
    const requestForContexts = (contexts: readonly ContextPlan[]) => {
        const first = contexts[0];
        if (first === undefined)
            throw new Error("MECE request group is empty.");
        const questionEntries = contexts.map((contextPlan) => {
            const question =
                contextPlan.request.questions[contextPlan.questionId];
            if (question === undefined) {
                throw new Error(
                    `MECE question ${contextPlan.questionId} is missing.`,
                );
            }
            return [contextPlan.questionId, question] as const;
        });
        if (
            new Set(questionEntries.map(([id]) => id)).size !== contexts.length
        ) {
            throw new Error("MECE request batch duplicates a question ID.");
        }
        const questions = Object.fromEntries(
            questionEntries.toSorted(([left], [right]) =>
                compareStrings(left, right),
            ),
        );
        return {
            state: first.request.state,
            questions,
        } satisfies SystemOneRequest;
    };
    const maxQuestions =
        binding.capabilities.maxQuestions ?? Number.MAX_SAFE_INTEGER;
    const batchSize =
        Number.isSafeInteger(maxQuestions) && maxQuestions > 0
            ? maxQuestions
            : 1;
    const requests = [...contextsByRequestKey.entries()]
        .flatMap(([requestKey, groupedContexts]) => {
            const grouped = groupedContexts.toSorted((left, right) =>
                compareStrings(left.obligationId, right.obligationId),
            );
            const first = grouped[0];
            if (first === undefined)
                throw new Error("MECE request group is empty.");
            if (
                grouped.some(
                    (contextPlan) =>
                        contextPlan.hashes.state !== first.stateHash,
                )
            ) {
                throw new Error(
                    "MECE request group has incompatible context states.",
                );
            }
            const batches: ContextPlan[][] = [];
            let batch: ContextPlan[] = [];
            for (const contextPlan of grouped) {
                const candidate = [...batch, contextPlan];
                const candidateFits =
                    candidate.length <= batchSize &&
                    assessSystemOneRequestBudget(
                        requestForContexts(candidate),
                        binding,
                    ).admitted;
                if (batch.length > 0 && !candidateFits) {
                    batches.push(batch);
                    batch = [contextPlan];
                } else {
                    batch = candidate;
                }
            }
            if (batch.length > 0) batches.push(batch);
            return batches.map((currentBatch) => {
                const request = requestForContexts(currentBatch);
                const budget = assessSystemOneRequestBudget(request, binding);
                const reasons = new Set<string>(budget.reasons);
                for (const contextPlan of currentBatch) {
                    for (const reason of contextPlan.capability.reasons)
                        reasons.add(reason);
                }
                const obligationIds = currentBatch
                    .map(({ obligationId }) => obligationId)
                    .toSorted(compareStrings);
                const contextPlanIds = currentBatch
                    .map(({ id }) => id)
                    .toSorted(compareStrings);
                const id = `request:${hashJson({ planId, requestKey, obligationIds, contextPlanIds })}`;
                const hashes = hashSystemOneRequest(request, binding.modelId);
                const base = {
                    id,
                    scopeId: first.scopeId,
                    request,
                    obligationIds,
                    contextPlanIds,
                    hashes,
                    budget,
                    admitted: reasons.size === 0,
                    reasons: [...reasons].toSorted(compareStrings),
                };
                return {
                    ...base,
                    plannedRequestHash: hashJson(base),
                };
            });
        })
        .toSorted((left, right) => compareStrings(left.id, right.id));

    if (obligations.length === 0)
        throw new Error("MECE plan has no enabled obligations.");
    const ruleManifest = {
        expectedRuleIds: loaded.expectedRuleIds,
        loadedRuleIds,
        disabledRules,
        rules: ruleManifestRules,
        hash: ruleManifestHash,
    };
    const planBody = {
        version: 1 as const,
        id: planId,
        binding: structuredClone(binding),
        experimentalOptIn: options.experimentalOptIn === true,
        sourceManifest,
        snapshotHash: sourceManifest.snapshotHash,
        ruleManifest,
        ruleManifestHash,
        questionDefinitions,
        questionManifestHash,
        obligations,
        contextPlans,
        requests,
    };
    return deepFreeze({
        ...planBody,
        planHash: hashJson(planBody),
    });
};

export type MecePlan = DeepReadonly<ReturnType<typeof buildMecePlan>>;
export type MecePlannedRequest = MecePlan["requests"][number];
