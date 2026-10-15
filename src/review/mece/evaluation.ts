import { classify } from "@/src/review/analysis.ts";
import { hashJson } from "@/src/review/audit/value.ts";
import { deepFreeze } from "@/src/review/immutable.ts";
import { hashSystemOneRequest } from "@/src/review/system-one-request.ts";
import { acceptsReportedModel } from "@/src/review/system-one-response-model.ts";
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

/** The obligation and context plan a request asks about, or a fail-closed error. */
const plannedObligation = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    obligationId: string,
) => {
    const contextPlan = plan.contextPlans.find(
        ({ obligationId: id }) => id === obligationId,
    );
    const obligation = plan.obligations.find(({ id }) => id === obligationId);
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
    return { contextPlan, obligation };
};

type PlannedObligation = ReturnType<typeof plannedObligation>;
type QuestionDefinition = MecePlan["questionDefinitions"][number];

/** Whether the request, its context plan, and the question manifest ask the same versioned question. */
const questionIdentityMatches = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    { contextPlan, obligation }: PlannedObligation,
    questionDefinition: QuestionDefinition,
) => {
    const ruleDefinition = plan.ruleManifest.rules.find(
        ({ id }) => id === obligation.ruleId,
    );
    const question = plannedRequest.request.questions[obligation.questionId];
    const contextQuestion =
        contextPlan.request.questions[obligation.questionId];
    const contextHashes = hashSystemOneRequest(
        contextPlan.request,
        plan.binding.modelId,
    );
    return (
        ruleDefinition !== undefined &&
        contextPlan.ruleId === obligation.ruleId &&
        contextPlan.questionId === obligation.questionId &&
        contextPlan.scopeId === obligation.scopeId &&
        question !== undefined &&
        contextQuestion !== undefined &&
        Object.keys(contextPlan.request.questions).length === 1 &&
        hashJson(question) === hashJson(contextQuestion) &&
        questionDefinition.hash ===
            hashJson({
                id: questionDefinition.id,
                version: questionDefinition.version,
                question,
            }) &&
        contextPlan.stateHash === contextHashes.state &&
        contextPlan.questionHash === contextHashes.questions &&
        questionDefinition.parentRule.id === ruleDefinition.parentRuleId &&
        questionDefinition.parentRule.version === ruleDefinition.version
    );
};

/** Each obligation of a request with its context plan and verified question definition. */
const plannedQuestionPlans = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
) =>
    plannedRequest.obligationIds.map((obligationId) => {
        const planned = plannedObligation(plan, plannedRequest, obligationId);
        const questionDefinition = plan.questionDefinitions.find(
            ({ id }) => id === planned.contextPlan.questionId,
        );
        if (
            questionDefinition === undefined ||
            !questionIdentityMatches(
                plan,
                plannedRequest,
                planned,
                questionDefinition,
            )
        ) {
            throw new Error(
                "MECE question, context, or parent identity does not match its obligation.",
            );
        }
        return { ...planned, questionDefinition };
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
    acceptsReportedModel(plan.binding.responseModel, result.reportedModel) &&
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

/** Every way a provider result fails to answer its admitted request, in check order. */
const providerResultIssues = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
    hashes: ReturnType<typeof hashSystemOneRequest>,
) => {
    const questionIds = Object.keys(plannedRequest.request.questions);
    const checks = [
        [
            hashJson(hashes) === hashJson(plannedRequest.hashes),
            "MECE planned request hashes are inconsistent.",
        ],
        [
            sameStringSet(questionIds, result.questionIds) &&
                sameStringSet(questionIds, Object.keys(result.answers)),
            "MECE result question and answer IDs do not match the planned request.",
        ],
        [
            resultIdentityMatches(plan, plannedRequest, result, hashes),
            "MECE result provider, model, capability, request, or context identity does not match.",
        ],
        [isValidUsageEvidence(result.usage), "MECE usage evidence is invalid."],
        [
            result.usage.every(({ phase }) => phase === "evaluation"),
            "MECE evaluation result contains non-evaluation usage evidence.",
        ],
        [
            result.usage.some(({ outcome }) => outcome === "succeeded"),
            "MECE successful evaluation has no successful usage attempt.",
        ],
        [
            Object.values(result.answers).every(isValidNoulAnswer),
            "MECE result contains an invalid Noul answer.",
        ],
    ] as const;
    return checks.flatMap(([passes, issue]) => (passes ? [] : [issue]));
};

/** A provider result checked against its admitted request: the answered evaluations, or why it is malformed. */
export type ProviderResultEvaluation =
    | { status: "answered"; evaluations: readonly AuditEvaluation[] }
    | { status: "answer-malformed"; issue: string };

const answeredEvaluation = (
    context: {
        readonly plannedRequest: MecePlannedRequest;
        readonly result: SystemOneResult;
        readonly hashes: ReturnType<typeof hashSystemOneRequest>;
        readonly partition: ReturnType<typeof plannedPartition>;
        readonly usage: ReturnType<typeof sanitizeUsage>;
    },
    {
        obligation,
        contextPlan,
        questionDefinition,
    }: ReturnType<typeof plannedQuestionPlans>[number],
): AuditEvaluation => {
    const { plannedRequest, result, hashes, partition, usage } = context;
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
            usage,
        },
    };
};

/**
 * Validates one complete provider result. A result that does not answer its
 * admitted request is returned as `answer-malformed`; an unbound plan throws.
 */
export const evaluateProviderResult = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
): ProviderResultEvaluation => {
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
    const [issue] = providerResultIssues(plan, plannedRequest, result, hashes);
    if (issue !== undefined) return { status: "answer-malformed", issue };
    const usage = sanitizeUsage(result.usage);
    const questions = plannedQuestionPlans(plan, plannedRequest);
    const partition = plannedPartition(plan, plannedRequest);
    return {
        status: "answered",
        evaluations: deepFreeze(
            questions.map((question) =>
                answeredEvaluation(
                    { plannedRequest, result, hashes, partition, usage },
                    question,
                ),
            ),
        ),
    };
};

/** Validates one complete provider result and emits a sanitized evaluation per obligation; a malformed result throws. */
export const createMeceEvaluation = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    result: SystemOneResult,
) => {
    const evaluated = evaluateProviderResult(plan, plannedRequest, result);
    if (evaluated.status === "answer-malformed")
        throw new MeceProviderResultValidationError(evaluated.issue);
    return evaluated.evaluations;
};

/** Rejects a failure stage that contradicts admission: an unadmitted request has no usage or other code. */
const assertFailureStage = (
    plannedRequest: MecePlannedRequest,
    usages: readonly SystemOneUsageAttempt[],
    code: MeceFailureCode | undefined,
) => {
    const conflicts = plannedRequest.admitted
        ? code === "request-not-admitted"
        : usages.length > 0 ||
          (code !== undefined && code !== "request-not-admitted");
    if (conflicts) {
        throw new Error(
            "MECE failure stage conflicts with request admission or usage evidence.",
        );
    }
    if (usages.some(({ phase }) => phase !== "evaluation")) {
        throw new Error(
            "MECE failed evaluation contains non-evaluation usage evidence.",
        );
    }
};

/** The failure code: explicit, else implied by admission and by the failure's type. */
const failureCodeFor = (
    plannedRequest: MecePlannedRequest,
    reason: unknown,
    code: MeceFailureCode | undefined,
): MeceFailureCode => {
    if (code !== undefined) return code;
    if (!plannedRequest.admitted) return "request-not-admitted";
    return reason instanceof MeceProviderResultValidationError
        ? "answer-malformed"
        : "provider-evaluation-failed";
};

/** Records a failed request without inventing provider answers or losing usage attempts. */
export const createFailedMeceEvaluations = (
    plan: MecePlan,
    plannedRequest: MecePlannedRequest,
    failure: {
        readonly reason: unknown;
        readonly usage?: readonly SystemOneUsageAttempt[];
        readonly code?: MeceFailureCode;
    },
) => {
    const { reason, usage = [], code: requestedCode } = failure;
    assertPlannedRequest(plan, plannedRequest);
    const questionPlans = plannedQuestionPlans(plan, plannedRequest);
    const partition = plannedPartition(plan, plannedRequest);
    const usages = sanitizeUsage(usage);
    assertFailureStage(plannedRequest, usages, requestedCode);
    const code = failureCodeFor(plannedRequest, reason, requestedCode);
    const reasonCodes = plannedRequest.admitted
        ? [code]
        : plannedRequest.reasons;
    const error = {
        code,
        reason: safeFailureReason(code, reasonCodes),
        reasonCodes,
    };
    const questionState = questionStateForFailureCode(code);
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
                    error,
                }) satisfies AuditEvaluation,
        ),
    );
};
