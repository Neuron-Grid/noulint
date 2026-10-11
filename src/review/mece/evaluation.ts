import { classify } from "@/src/review/analysis.ts";
import { deepFreeze, hashJson } from "@/src/review/audit/value.ts";
import { hashSystemOneRequest } from "@/src/review/providers/system-one/foundation.ts";
import type {
    SystemOneAnswer,
    SystemOneEvaluationContext,
    SystemOneResult,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";
import {
    type AuditEvaluation,
    type MeceFailureCode,
    questionStateForFailureCode,
    safeFailureReason,
    sanitizeUsage,
} from "./evaluation-evidence.ts";
import { sameStringSet } from "./identifiers.ts";
import type { MecePlan, MecePlannedRequest } from "./plan.ts";
import { assertPlannedRequest } from "./plan-integrity.ts";

class MeceProviderResultValidationError extends Error {
    readonly code = "answer-malformed";

    constructor() {
        super("Provider result failed MECE response validation.");
        this.name = "MeceProviderResultValidationError";
    }
}

const plannedPartition = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) => {
    const partitionPlan = plan.partitionPlans.find(
        ({ id }) => id === plannedRequest.partitionPlanId,
    );
    const partition = partitionPlan?.partitions.find(
        ({ id }) => id === plannedRequest.partitionId,
    );
    if (
        partitionPlan === undefined ||
        partition === undefined ||
        partition.stateHash !== plannedRequest.hashes.state ||
        !plannedRequest.obligationIds.every((id) =>
            partitionPlan.obligationIds.includes(id),
        )
    ) {
        throw new Error(
            "MECE request is not bound to a planned context partition.",
        );
    }
    return { partitionPlanId: partitionPlan.id, partitionId: partition.id };
};

const plannedQuestionPlans = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) =>
    plannedRequest.obligationIds.map((obligationId) => {
        const contextPlan = plan.contextPlans.find(
            ({ obligationId: id }) => id === obligationId,
        );
        const obligation = plan.obligations.find(
            ({ id }) => id === obligationId,
        );
        if (contextPlan === undefined || obligation === undefined) {
            throw new Error(
                "MECE request references an unknown obligation or context plan.",
            );
        }
        if (!plannedRequest.contextPlanIds.includes(contextPlan.id)) {
            throw new Error(
                "MECE request context-plan assignment does not match its obligation.",
            );
        }
        const questionDefinition = plan.questionDefinitions.find(
            ({ id }) => id === contextPlan.questionId,
        );
        const ruleDefinition = plan.ruleManifest.rules.find(
            ({ id }) => id === obligation.ruleId,
        );
        const question =
            plannedRequest.request.questions[obligation.questionId];
        const contextQuestion =
            contextPlan.request.questions[obligation.questionId];
        const contextHashes = hashSystemOneRequest(
            contextPlan.request,
            plan.binding.modelId,
        );
        if (
            questionDefinition === undefined ||
            ruleDefinition === undefined ||
            contextPlan.ruleId !== obligation.ruleId ||
            contextPlan.questionId !== obligation.questionId ||
            contextPlan.scopeId !== obligation.scopeId ||
            question === undefined ||
            contextQuestion === undefined ||
            Object.keys(contextPlan.request.questions).length !== 1 ||
            hashJson(question) !== hashJson(contextQuestion) ||
            questionDefinition.hash !==
                hashJson({
                    id: questionDefinition.id,
                    version: questionDefinition.version,
                    question,
                }) ||
            contextPlan.stateHash !== contextHashes.state ||
            contextPlan.questionHash !== contextHashes.questions ||
            questionDefinition.parentRule.id !== ruleDefinition.parentRuleId ||
            questionDefinition.parentRule.version !== ruleDefinition.version
        ) {
            throw new Error(
                "MECE question, context, or parent identity does not match its obligation.",
            );
        }
        return { obligation, contextPlan, questionDefinition };
    });

const auditIdentityFor = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) => ({
    planId: plan.id,
    snapshotHash: plan.snapshotHash,
    ruleManifestHash: plan.ruleManifestHash,
    scopeId: plannedRequest.scopeId,
    contextPlanIds: plannedRequest.contextPlanIds,
    obligationIds: plannedRequest.obligationIds,
});

/** Creates the canonical provider context bound to an admitted planned request. */
export const meceEvaluationContext = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) => {
    assertPlannedRequest(plan, plannedRequest);
    if (!plannedRequest.admitted) {
        throw new Error(
            "MECE cannot create a provider context for a request that failed admission.",
        );
    }
    return deepFreeze({
        evaluationId: plannedRequest.id,
        modelId: plan.binding.modelId,
        experimentalOptIn: plan.experimentalOptIn,
        usagePhase: "evaluation" as const,
        audit: auditIdentityFor(plan, plannedRequest),
    } satisfies SystemOneEvaluationContext);
};

const validateResult = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
) => {
    assertPlannedRequest(plan, plannedRequest);
    if (!plannedRequest.admitted)
        throw new Error(
            "MECE cannot evaluate a request that failed admission.",
        );
    const hashes = hashSystemOneRequest(
        plannedRequest.request,
        plan.binding.modelId,
    );
    if (hashJson(hashes) !== hashJson(plannedRequest.hashes)) {
        throw new Error("MECE planned request hashes are inconsistent.");
    }
    const questionIds = Object.keys(plannedRequest.request.questions);
    const answerIds = Object.keys(result.answers);
    if (
        !sameStringSet(questionIds, result.questionIds) ||
        !sameStringSet(questionIds, answerIds)
    ) {
        throw new Error(
            "MECE result question and answer IDs do not match the planned request.",
        );
    }
    if (
        result.providerId !== plan.binding.providerId ||
        result.modelId !== plan.binding.modelId ||
        result.requestedModel !== plan.binding.requestModel ||
        result.reportedModel !== plan.binding.responseModel ||
        result.capabilityVersion !==
            plan.binding.capabilities.capabilityVersion ||
        result.context.evaluationId !== plannedRequest.id ||
        result.context.modelId !== plan.binding.modelId ||
        result.context.experimentalOptIn !== plan.experimentalOptIn ||
        result.context.usagePhase !== "evaluation" ||
        hashJson(result.context.audit) !==
            hashJson(auditIdentityFor(plan, plannedRequest)) ||
        hashJson(result.hashes) !== hashJson(hashes)
    ) {
        throw new Error(
            "MECE result provider, model, capability, request, or context identity does not match.",
        );
    }
    const usages = sanitizeUsage(result.usage);
    if (usages.some(({ phase }) => phase !== "evaluation")) {
        throw new Error(
            "MECE evaluation result contains non-evaluation usage evidence.",
        );
    }
    if (
        usages.length === 0 ||
        !usages.some(({ outcome }) => outcome === "succeeded")
    ) {
        throw new Error(
            "MECE successful evaluation has no successful usage attempt.",
        );
    }
    for (const answer of Object.values(result.answers)) {
        if (
            answer.type !== "noul" ||
            !Number.isFinite(answer.noul) ||
            answer.noul < 0 ||
            answer.noul > 1
        ) {
            throw new Error("MECE result contains an invalid Noul answer.");
        }
    }
    return { hashes, usages };
};

/** Validates one complete provider result and emits a sanitized evaluation per obligation. */
export const createMeceEvaluation = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
) => {
    assertPlannedRequest(plan, plannedRequest);
    if (!plannedRequest.admitted) {
        throw new Error(
            "MECE cannot evaluate a request that failed admission.",
        );
    }
    let validated: ReturnType<typeof validateResult>;
    try {
        validated = validateResult(plan, plannedRequest, result);
    } catch {
        throw new MeceProviderResultValidationError();
    }
    const questions = plannedQuestionPlans(plan, plannedRequest);
    const partition = plannedPartition(plan, plannedRequest);
    return deepFreeze(
        questions.map(({ obligation, contextPlan, questionDefinition }) => {
            const answer: SystemOneAnswer | undefined =
                result.answers[obligation.questionId];
            if (answer === undefined || answer.type !== "noul") {
                throw new Error(
                    `MECE result is missing Noul answer ${obligation.questionId}.`,
                );
            }
            return {
                obligationId: obligation.id,
                questionId: obligation.questionId,
                contextPlanId: contextPlan.id,
                ...partition,
                requestId: plannedRequest.id,
                questionState: "answered" as const,
                probability: answer.noul,
                status: classify(answer.noul),
                evidence: {
                    providerId: result.providerId,
                    modelId: result.modelId,
                    requestedModel: result.requestedModel,
                    reportedModel: result.reportedModel,
                    capabilityVersion: result.capabilityVersion,
                    hashes: validated.hashes,
                    questionHash: questionDefinition.hash,
                    usage: validated.usages,
                },
            } satisfies AuditEvaluation;
        }),
    );
};

/** Records a failed request without inventing provider answers or losing usage attempts. */
export const createFailedMeceEvaluations = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    reason: unknown,
    usage: readonly SystemOneUsageAttempt[] = [],
    options: { code?: MeceFailureCode } = {},
) => {
    assertPlannedRequest(plan, plannedRequest);
    const questionPlans = plannedQuestionPlans(plan, plannedRequest);
    const partition = plannedPartition(plan, plannedRequest);
    const usages = sanitizeUsage(usage);
    if (
        (!plannedRequest.admitted &&
            (usages.length > 0 ||
                (options.code !== undefined &&
                    options.code !== "request-not-admitted"))) ||
        (plannedRequest.admitted && options.code === "request-not-admitted")
    ) {
        throw new Error(
            "MECE failure stage conflicts with request admission or usage evidence.",
        );
    }
    if (usages.some(({ phase }) => phase !== "evaluation")) {
        throw new Error(
            "MECE failed evaluation contains non-evaluation usage evidence.",
        );
    }
    const code =
        options.code ??
        (!plannedRequest.admitted
            ? "request-not-admitted"
            : reason instanceof MeceProviderResultValidationError
              ? "answer-malformed"
              : "provider-evaluation-failed");
    const questionState = questionStateForFailureCode(code);
    const reasonCodes = plannedRequest.admitted
        ? [code]
        : plannedRequest.reasons;
    const failureReason = safeFailureReason(code, reasonCodes);
    return deepFreeze(
        questionPlans.map(
            ({ obligation, contextPlan, questionDefinition }) =>
                ({
                    obligationId: obligation.id,
                    questionId: obligation.questionId,
                    contextPlanId: contextPlan.id,
                    ...partition,
                    requestId: plannedRequest.id,
                    questionState,
                    status: "ERROR" as const,
                    evidence: {
                        providerId: plan.binding.providerId,
                        modelId: plan.binding.modelId,
                        requestedModel: plan.binding.requestModel,
                        capabilityVersion:
                            plan.binding.capabilities.capabilityVersion,
                        hashes: plannedRequest.hashes,
                        questionHash: questionDefinition.hash,
                        usage: usages,
                    },
                    error: { code, reason: failureReason, reasonCodes },
                }) satisfies AuditEvaluation,
        ),
    );
};
