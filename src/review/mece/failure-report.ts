import { classify } from "@/src/review/analysis.ts";
import {
    compareStrings,
    deepFreeze,
    hashJson,
} from "@/src/review/audit/value.ts";
import { summarizeSystemOneUsage } from "@/src/review/system-one-usage.ts";
import {
    type AuditEvaluation,
    evaluationKey,
    plannedEvaluationKeys,
    questionStateForFailureCode,
    safeFailureReason,
    sanitizeFailureReportUsage,
    sanitizeUsage,
} from "./evaluation-evidence.ts";
import { exactSet, sortedUnique } from "./identifiers.ts";
import type { MecePlan } from "./plan.ts";
import { assertPlanIntegrity } from "./plan-integrity.ts";

const validateFailureEvaluationSet = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    exactSet(
        plannedEvaluationKeys(plan),
        evaluations.map(({ obligationId, partitionId }) =>
            evaluationKey(obligationId, partitionId),
        ),
        "failure-report evaluation pairs",
    );
    const contexts = new Map(
        plan.contextPlans.map((contextPlan) => [
            contextPlan.obligationId,
            contextPlan,
        ]),
    );
    const obligations = new Map(
        plan.obligations.map((obligation) => [obligation.id, obligation]),
    );
    for (const evaluation of evaluations) {
        const contextPlan = contexts.get(evaluation.obligationId);
        const obligation = obligations.get(evaluation.obligationId);
        const request = plan.requests.find(
            ({ id }) => id === evaluation.requestId,
        );
        const questionDefinition = plan.questionDefinitions.find(
            ({ id }) => id === evaluation.questionId,
        );
        if (
            contextPlan === undefined ||
            obligation === undefined ||
            request === undefined ||
            questionDefinition === undefined ||
            contextPlan.id !== evaluation.contextPlanId ||
            obligation.questionId !== evaluation.questionId ||
            request.partitionPlanId !== evaluation.partitionPlanId ||
            request.partitionId !== evaluation.partitionId ||
            !request.obligationIds.includes(evaluation.obligationId) ||
            !request.contextPlanIds.includes(evaluation.contextPlanId) ||
            questionDefinition.hash !== evaluation.evidence.questionHash ||
            hashJson(evaluation.evidence.hashes) !== hashJson(request.hashes) ||
            evaluation.evidence.providerId !== plan.binding.providerId ||
            evaluation.evidence.modelId !== plan.binding.modelId ||
            evaluation.evidence.requestedModel !== plan.binding.requestModel ||
            evaluation.evidence.capabilityVersion !==
                plan.binding.capabilities.capabilityVersion
        ) {
            throw new Error(
                "MECE failure report contains an evaluation outside its planned binding.",
            );
        }
        const usage = sanitizeUsage(evaluation.evidence.usage);
        if (evaluation.status === "ERROR") {
            const expectedReasonCodes = request.admitted
                ? [evaluation.error.code]
                : request.reasons;
            const codeMatchesAdmission = request.admitted
                ? evaluation.error.code !== "request-not-admitted"
                : evaluation.error.code === "request-not-admitted";
            const expectedQuestionState = questionStateForFailureCode(
                evaluation.error.code,
            );
            if (
                evaluation.error.reason !==
                    safeFailureReason(
                        evaluation.error.code,
                        evaluation.error.reasonCodes,
                    ) ||
                hashJson(evaluation.error.reasonCodes) !==
                    hashJson(expectedReasonCodes) ||
                !codeMatchesAdmission ||
                evaluation.questionState !== expectedQuestionState
            ) {
                throw new Error(
                    "MECE failure report contains an invalid failed-question lifecycle.",
                );
            }
        } else if (
            evaluation.questionState !== "answered" ||
            !Number.isFinite(evaluation.probability) ||
            evaluation.probability < 0 ||
            evaluation.probability > 1 ||
            evaluation.status !== classify(evaluation.probability) ||
            evaluation.evidence.reportedModel !== plan.binding.responseModel ||
            usage.length === 0 ||
            !usage.some(({ outcome }) => outcome === "succeeded")
        ) {
            throw new Error(
                "MECE failure report contains an invalid answered-question lifecycle.",
            );
        }
    }
    for (const request of plan.requests) {
        const requestEvaluations = evaluations.filter(
            ({ requestId }) => requestId === request.id,
        );
        exactSet(
            request.obligationIds,
            requestEvaluations.map(({ obligationId }) => obligationId),
            "failure-report request IDs",
        );
        if (
            sortedUnique(
                requestEvaluations.map(({ questionState }) => questionState),
            ).length !== 1 ||
            sortedUnique(
                requestEvaluations.map(({ evidence }) =>
                    hashJson(evidence.usage),
                ),
            ).length !== 1
        ) {
            throw new Error(
                "MECE request has inconsistent terminal states or usage in the failure report.",
            );
        }
    }
    return evaluations.toSorted(
        (left, right) =>
            compareStrings(left.obligationId, right.obligationId) ||
            compareStrings(left.requestId, right.requestId),
    );
};

/** Produces a sanitized terminal-state report when no complete certificate can be issued. */
export const createMeceFailureReport = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    assertPlanIntegrity(plan);
    const verified = validateFailureEvaluationSet(plan, evaluations);
    const failures = verified.filter(
        (
            evaluation,
        ): evaluation is Extract<AuditEvaluation, { status: "ERROR" }> =>
            evaluation.status === "ERROR",
    );
    if (failures.length === 0)
        throw new Error(
            "MECE failure report requires at least one failed obligation.",
        );
    const obligationIds = plan.obligations
        .map(({ id }) => id)
        .toSorted(compareStrings);
    const body = {
        version: 1 as const,
        planId: plan.id,
        planHash: plan.planHash,
        snapshotHash: plan.snapshotHash,
        ruleManifestHash: plan.ruleManifestHash,
        questionManifestHash: plan.questionManifestHash,
        planned: obligationIds,
        contextPlanned: plan.contextPlans
            .map(({ obligationId, id }) => ({ obligationId, id }))
            .toSorted((left, right) =>
                compareStrings(left.obligationId, right.obligationId),
            ),
        evaluated: obligationIds,
        partitionPlans: plan.partitionPlans.map((partitionPlan) => ({
            id: partitionPlan.id,
            method: partitionPlan.method,
            evaluationScope: partitionPlan.evaluationScope,
            obligationIds: partitionPlan.obligationIds,
            partitionIds: partitionPlan.partitions.map(({ id }) => id),
            admitted: partitionPlan.admitted,
            reasons: partitionPlan.reasons,
        })),
        lifecycle: verified.map(
            ({
                obligationId,
                questionId,
                contextPlanId,
                partitionPlanId,
                partitionId,
                requestId,
                questionState,
                status,
            }) => ({
                obligationId,
                questionId,
                contextPlanId,
                partitionPlanId,
                partitionId,
                requestId,
                questionState,
                status,
            }),
        ),
        errors: failures.map(
            ({ obligationId, partitionId, requestId, error }) => ({
                obligationId,
                partitionId,
                requestId,
                code: error.code,
                reason: error.reason,
                reasonCodes: error.reasonCodes,
            }),
        ),
        requests: plan.requests.map((request) => {
            const requestEvaluation = verified.find(
                ({ requestId }) => requestId === request.id,
            );
            const usage = sanitizeFailureReportUsage(
                requestEvaluation?.evidence.usage ?? [],
            );
            return {
                id: request.id,
                plannedRequestHash: request.plannedRequestHash,
                requestHash: request.hashes.request,
                stateHash: request.hashes.state,
                questionSetHash: request.hashes.questions,
                partitionPlanId: request.partitionPlanId,
                partitionId: request.partitionId,
                obligationIds: request.obligationIds,
                contextPlanIds: request.contextPlanIds,
                usage,
                usageSummary: summarizeSystemOneUsage(usage),
            };
        }),
        aggregated: [],
        aggregation: "not-issued" as const,
        certificate: "not-issued" as const,
        /** Distinct obligations with at least one failed partition evaluation. */
        failureCount: sortedUnique(
            failures.map(({ obligationId }) => obligationId),
        ).length,
        failedEvaluationCount: failures.length,
    };
    return deepFreeze({ ...body, hash: hashJson(body) });
};
