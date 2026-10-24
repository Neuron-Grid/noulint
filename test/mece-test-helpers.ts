import { SYSTEM_ONE_PROVIDER_MODEL_BINDINGS } from "@/src/adapters/providers/system-one/catalog.ts";
import type { AuditRuleDefinition } from "@/src/audit/audit-rules.ts";
import type { ReviewFileContext, ReviewInput } from "@/src/audit/input.ts";
import {
    type createMecePlan,
    meceEvaluationContext,
} from "@/src/audit/mece.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import type { SystemOneResult } from "@/src/audit/system-one/model.ts";
import { reportedModelFor } from "@/test/system-one-model-helpers.ts";

const registeredBinding = SYSTEM_ONE_PROVIDER_MODEL_BINDINGS[0];

/** Finite local budgets keep partition and budget-integrity fixtures independent of the Jev default. */
export const binding = {
    ...registeredBinding,
    capabilities: {
        ...registeredBinding.capabilities,
        maxBodyBytes: 1024 * 1024,
        maxInputBytes: 48_000,
        contextWindowTokens: 64_000,
        contextSafetyMarginTokens: 16_000,
        maxStatePlusLongestQuestionTokens: 32_000,
        stateQuestionSafetyMarginTokens: 8_000,
    },
};

export const createInput = (
    sourceContext: ReviewFileContext[] = [
        {
            path: "src/a.ts",
            content: "export const value = 1;\n",
            truncated: false,
        },
    ],
): ReviewInput => ({
    source: "diff",
    labels: {
        change: "diff",
        noChanges: "no changes",
        noReviewableChanges: "no reviewable changes",
        noDiff: "no diff",
    },
    changedPaths: sourceContext.map(({ path }) => path),
    reviewablePaths: sourceContext.map(({ path }) => path),
    diff: "diff --git a/src/a.ts b/src/a.ts\n+export const value = 1;\n",
    sourceContext,
    skippedSensitive: [],
    skippedGenerated: [],
    skippedUnsupported: [],
});

export const question = (
    instructions = "Does this code satisfy the test rule?",
): NoulQuestion => ({
    type: "noul",
    instructions,
    criteria: {
        true: "The exact violation is present.",
        false: "The exact violation is absent.",
    },
});

export const customRule = (
    scope: AuditRuleDefinition["scope"] = "file",
    requiredSources: readonly string[] = ["@file"],
    dependencyRelations: AuditRuleDefinition["dependencyRelations"] = [],
): AuditRuleDefinition => ({
    id: "test-rule",
    version: 1,
    questionId: "test-rule",
    parentRuleId: "test-rule",
    scope,
    requiredSources,
    dependencyRelations,
    enabled: true,
    origin: "custom",
});

export const customOptions = (rule: AuditRuleDefinition = customRule()) => ({
    rules: [rule],
    questions: { [rule.questionId]: question() },
});

export const firstRequest = (plan: ReturnType<typeof createMecePlan>) => {
    const request = plan.requests[0];
    if (request === undefined) throw new Error("Expected a planned request.");
    return request;
};

export const createResult = (
    plan: ReturnType<typeof createMecePlan>,
    plannedRequest: ReturnType<typeof createMecePlan>["requests"][number],
): SystemOneResult => ({
    providerId: plan.binding.providerId,
    modelId: plan.binding.modelId,
    requestedModel: plan.binding.requestModel,
    reportedModel: reportedModelFor(plan.binding.responseModel),
    capabilityVersion: plan.binding.capabilities.capabilityVersion,
    questionIds: Object.keys(plannedRequest.request.questions),
    answers: Object.fromEntries(
        Object.keys(plannedRequest.request.questions).map((id) => [
            id,
            { type: "noul" as const, noul: 0.1 },
        ]),
    ),
    usage: [
        {
            phase: "evaluation",
            attempt: 1,
            retry: false,
            outcome: "succeeded",
            httpStatus: 200,
            usage: { unit: "tokens", input: 20, output: 2 },
        },
    ],
    hashes: plannedRequest.hashes,
    context: meceEvaluationContext(plan, plannedRequest),
});
