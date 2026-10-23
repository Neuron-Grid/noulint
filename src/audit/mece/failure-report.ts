import { compareStrings, hashJson } from "@/src/audit/coverage/value.ts";
import { deepFreeze } from "@/src/audit/immutable.ts";
import {
    type AuditEvaluation,
    evaluationKey,
    plannedEvaluationKeys,
    questionStateForFailureCode,
    safeFailureReason,
    sanitizeFailureReportUsage,
    sanitizeUsage,
} from "@/src/audit/mece/evaluation-evidence.ts";
import { exactSet, sortedUnique } from "@/src/audit/mece/identifiers.ts";
import type { MecePlan } from "@/src/audit/mece/plan.ts";
import { assertPlanIntegrity } from "@/src/audit/mece/plan-integrity.ts";
import { customSystemOneBindingFailure } from "@/src/audit/system-one/provider-definition.ts";
import { acceptsReportedModel } from "@/src/audit/system-one-response-model.ts";
import { summarizeSystemOneUsage } from "@/src/audit/system-one-usage.ts";
import { classify } from "@/src/audit/verdict.ts";

type FailedEvaluation = Extract<AuditEvaluation, { status: "ERROR" }>;
type PlannedRequest = MecePlan["requests"][number];

/** The planned context, obligation, request, and question of an evaluation, when they exist. */
const plannedRecordsFor = (plan: MecePlan) => {
    const contexts = new Map(
        plan.contextPlans.map((contextPlan) => [
            contextPlan.obligationId,
            contextPlan,
        ]),
    );
    const obligations = new Map(
        plan.obligations.map((obligation) => [obligation.id, obligation]),
    );
    return (evaluation: AuditEvaluation) => ({
        contextPlan: contexts.get(evaluation.obligationId),
        obligation: obligations.get(evaluation.obligationId),
        request: plan.requests.find(({ id }) => id === evaluation.requestId),
        questionDefinition: plan.questionDefinitions.find(
            ({ id }) => id === evaluation.questionId,
        ),
    });
};

/** Whether the evidence names the plan's provider, model, and capability binding. */
const matchesPlannedBinding = (plan: MecePlan, evaluation: AuditEvaluation) =>
    evaluation.evidence.providerId === plan.binding.providerId &&
    evaluation.evidence.modelId === plan.binding.modelId &&
    evaluation.evidence.requestedModel === plan.binding.requestModel &&
    evaluation.evidence.capabilityVersion ===
        plan.binding.capabilities.capabilityVersion;

/** Returns the evaluation's planned request, or throws if any planned identity disagrees. */
const plannedRequestOf = (
    plan: MecePlan,
    evaluation: AuditEvaluation,
    planned: ReturnType<typeof plannedRecordsFor>,
): PlannedRequest => {
    const { contextPlan, obligation, request, questionDefinition } =
        planned(evaluation);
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
        !matchesPlannedBinding(plan, evaluation)
    ) {
        throw new Error(
            "MECE failure report contains an evaluation outside its planned binding.",
        );
    }
    return request;
};

/** A failed question records the sanitized reason and state that its admission implies. */
const failedLifecycleIsValid = (
    evaluation: FailedEvaluation,
    request: PlannedRequest,
) => {
    const { code, reason, reasonCodes } = evaluation.error;
    const expectedReasonCodes = request.admitted ? [code] : request.reasons;
    const codeMatchesAdmission =
        request.admitted === (code !== "request-not-admitted");
    return (
        reason === safeFailureReason(code, reasonCodes) &&
        hashJson(reasonCodes) === hashJson(expectedReasonCodes) &&
        codeMatchesAdmission &&
        evaluation.questionState === questionStateForFailureCode(code)
    );
};

/** An answered question has a classified probability, the bound response model, and a successful attempt. */
const answeredLifecycleIsValid = (
    plan: MecePlan,
    evaluation: Exclude<AuditEvaluation, FailedEvaluation>,
) => {
    const usage = sanitizeUsage(evaluation.evidence.usage);
    return (
        evaluation.questionState === "answered" &&
        Number.isFinite(evaluation.probability) &&
        evaluation.probability >= 0 &&
        evaluation.probability <= 1 &&
        evaluation.status === classify(evaluation.probability) &&
        acceptsReportedModel(
            plan.binding.responseModel,
            evaluation.evidence.reportedModel,
        ) &&
        usage.length > 0 &&
        usage.some(({ outcome }) => outcome === "succeeded")
    );
};

const assertEvaluationLifecycle = (
    plan: MecePlan,
    evaluation: AuditEvaluation,
    request: PlannedRequest,
) => {
    if (evaluation.status === "ERROR") {
        if (!failedLifecycleIsValid(evaluation, request))
            throw new Error(
                "MECE failure report contains an invalid failed-question lifecycle.",
            );
    } else if (!answeredLifecycleIsValid(plan, evaluation)) {
        throw new Error(
            "MECE failure report contains an invalid answered-question lifecycle.",
        );
    }
};

/** Every request's evaluations cover its obligations and share one terminal state and usage. */
const assertRequestsConsistent = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    for (const request of plan.requests) {
        const requestEvaluations = evaluations.filter(
            ({ requestId }) => requestId === request.id,
        );
        exactSet(
            request.obligationIds,
            requestEvaluations.map(({ obligationId }) => obligationId),
            "failure-report request IDs",
        );
        const states = sortedUnique(
            requestEvaluations.map(({ questionState }) => questionState),
        );
        const usages = sortedUnique(
            requestEvaluations.map(({ evidence }) => hashJson(evidence.usage)),
        );
        if (states.length !== 1 || usages.length !== 1) {
            throw new Error(
                "MECE request has inconsistent terminal states or usage in the failure report.",
            );
        }
    }
};

/** Verifies every planned evaluation pair, binding, and lifecycle; returns them in report order. */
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
    const planned = plannedRecordsFor(plan);
    for (const evaluation of evaluations)
        assertEvaluationLifecycle(
            plan,
            evaluation,
            plannedRequestOf(plan, evaluation, planned),
        );
    assertRequestsConsistent(plan, evaluations);
    return evaluations.toSorted(
        (left, right) =>
            compareStrings(left.obligationId, right.obligationId) ||
            compareStrings(left.requestId, right.requestId),
    );
};

const partitionPlanSummaries = (plan: MecePlan) =>
    plan.partitionPlans.map((partitionPlan) => ({
        id: partitionPlan.id,
        method: partitionPlan.method,
        evaluationScope: partitionPlan.evaluationScope,
        obligationIds: partitionPlan.obligationIds,
        partitionIds: partitionPlan.partitions.map(({ id }) => id),
        admitted: partitionPlan.admitted,
        reasons: partitionPlan.reasons,
    }));

const lifecycleRecords = (evaluations: readonly AuditEvaluation[]) =>
    evaluations.map(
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
    );

const errorRecords = (failures: readonly FailedEvaluation[]) =>
    failures.map(({ obligationId, partitionId, requestId, error }) => ({
        obligationId,
        partitionId,
        requestId,
        code: error.code,
        reason: error.reason,
        reasonCodes: error.reasonCodes,
    }));

/** Each planned request's identity with the sanitized usage of its evaluations. */
const requestRecords = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) =>
    plan.requests.map((request) => {
        const usage = sanitizeFailureReportUsage(
            evaluations.find(({ requestId }) => requestId === request.id)
                ?.evidence.usage ?? [],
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
    });

/** Produces a sanitized terminal-state report when no complete certificate can be issued. */
export const createMeceFailureReport = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
    assertPlanIntegrity(plan);
    const bindingFailure = customSystemOneBindingFailure(plan.binding);
    if (bindingFailure !== null) throw new Error(bindingFailure);
    const verified = validateFailureEvaluationSet(plan, evaluations);
    const failures = verified.filter(
        (evaluation): evaluation is FailedEvaluation =>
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
        ...(plan.binding.definition === undefined
            ? {}
            : { binding: structuredClone(plan.binding) }),
        planned: obligationIds,
        contextPlanned: plan.contextPlans
            .map(({ obligationId, id }) => ({ obligationId, id }))
            .toSorted((left, right) =>
                compareStrings(left.obligationId, right.obligationId),
            ),
        evaluated: obligationIds,
        partitionPlans: partitionPlanSummaries(plan),
        lifecycle: lifecycleRecords(verified),
        errors: errorRecords(failures),
        requests: requestRecords(plan, verified),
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
