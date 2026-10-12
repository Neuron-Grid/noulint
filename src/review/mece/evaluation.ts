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
    isValidUsageEvidence,
    type MeceFailureCode,
    questionStateForFailureCode,
    safeFailureReason,
    sanitizeUsage,
} from "./evaluation-evidence.ts";
import { sameStringSet } from "./identifiers.ts";
import type { MecePlan, MecePlannedRequest } from "./plan.ts";
import { assertPlannedRequest } from "./plan-integrity.ts";

/** A provider result that is not a valid answer to its planned request. */
class MeceProviderResultValidationError extends Error {
    readonly code = "answer-malformed";
    readonly detail: string;

    constructor(detail: string) {
        super("Provider result failed MECE response validation.");
        this.name = "MeceProviderResultValidationError";
        this.detail = detail;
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

const resultIdentityMatches = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
    hashes: ReturnType<typeof hashSystemOneRequest>,
) =>
    result.providerId === plan.binding.providerId &&
    result.modelId === plan.binding.modelId &&
    result.requestedModel === plan.binding.requestModel &&
    result.reportedModel === plan.binding.responseModel &&
    result.capabilityVersion === plan.binding.capabilities.capabilityVersion &&
    result.context.evaluationId === plannedRequest.id &&
    result.context.modelId === plan.binding.modelId &&
    result.context.experimentalOptIn === plan.experimentalOptIn &&
    result.context.usagePhase === "evaluation" &&
    hashJson(result.context.audit) ===
        hashJson(auditIdentityFor(plan, plannedRequest)) &&
    hashJson(result.hashes) === hashJson(hashes);

const isValidNoulAnswer = (answer: SystemOneAnswer) =>
    answer.type === "noul" &&
    Number.isFinite(answer.noul) &&
    answer.noul >= 0 &&
    answer.noul <= 1;

/** Returns why a provider result is not a valid answer to its admitted request, or `null`. */
const providerResultIssue = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
    hashes: ReturnType<typeof hashSystemOneRequest>,
) => {
    if (hashJson(hashes) !== hashJson(plannedRequest.hashes))
        return "MECE planned request hashes are inconsistent.";
    const questionIds = Object.keys(plannedRequest.request.questions);
    if (
        !sameStringSet(questionIds, result.questionIds) ||
        !sameStringSet(questionIds, Object.keys(result.answers))
    )
        return "MECE result question and answer IDs do not match the planned request.";
    if (!resultIdentityMatches(plan, plannedRequest, result, hashes))
        return "MECE result provider, model, capability, request, or context identity does not match.";
    if (!isValidUsageEvidence(result.usage))
        return "MECE usage evidence is invalid.";
    if (result.usage.some(({ phase }) => phase !== "evaluation"))
        return "MECE evaluation result contains non-evaluation usage evidence.";
    if (!result.usage.some(({ outcome }) => outcome === "succeeded"))
        return "MECE successful evaluation has no successful usage attempt.";
    if (!Object.values(result.answers).every(isValidNoulAnswer))
        return "MECE result contains an invalid Noul answer.";
    return null;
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
    const hashes = hashSystemOneRequest(
        plannedRequest.request,
        plan.binding.modelId,
    );
    const issue = providerResultIssue(plan, plannedRequest, result, hashes);
    if (issue !== null) throw new MeceProviderResultValidationError(issue);
    const usages = sanitizeUsage(result.usage);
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
                    hashes,
                    questionHash: questionDefinition.hash,
                    usage: usages,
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
