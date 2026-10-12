import {
    compareStrings,
    deepFreeze,
    hashJson,
} from "@/src/review/audit/value.ts";
import { summarizeSystemOneUsage } from "@/src/review/system-one-usage.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";
import {
    aggregateMeceEvaluations,
    MECE_AGGREGATION_METHOD,
    type MeceAggregatedResult,
} from "./aggregation.ts";
import {
    type AuditEvaluation,
    evaluationPayload,
    validateEvaluationSet,
} from "./evaluation-evidence.ts";
import { exactSet } from "./identifiers.ts";
import type { MecePlan } from "./plan.ts";
import { assertPlanIntegrity } from "./plan-integrity.ts";
import type { SourceManifest } from "./source-manifest.ts";

const contextPlanCertificateRecord = (
    contextPlan: MecePlan["contextPlans"][number],
) => ({
    id: contextPlan.id,
    obligationId: contextPlan.obligationId,
    ruleId: contextPlan.ruleId,
    questionId: contextPlan.questionId,
    scopeId: contextPlan.scopeId,
    requiredSources: contextPlan.requiredSources,
    sourceIds: contextPlan.sourceIds,
    missingSources: contextPlan.missingSources,
    dependencyRelations: contextPlan.dependencyRelations,
    includedChunks: contextPlan.includedChunks,
    byteCoverage: contextPlan.byteCoverage,
    stateHash: contextPlan.stateHash,
    questionHash: contextPlan.questionHash,
    budget: contextPlan.budget,
    capability: contextPlan.capability,
    binding: contextPlan.binding,
});

export type MeceCertificateRequest = {
    id: string;
    plannedRequestHash: string;
    requestHash: string;
    stateHash: string;
    questionSetHash: string;
    scopeId: string;
    partitionPlanId: string;
    partitionId: string;
    obligationIds: readonly string[];
    contextPlanIds: readonly string[];
    /** Hash of the validated structured answers this request produced. */
    responseHash: string;
    usage: readonly SystemOneUsageAttempt[];
};

export type MeceCertificate = {
    version: 2;
    planId: string;
    planHash: string;
    snapshotHash: string;
    ruleManifestHash: string;
    questionManifestHash: string;
    snapshotManifest: SourceManifest;
    ruleManifest: MecePlan["ruleManifest"];
    questionDefinitions: MecePlan["questionDefinitions"];
    obligations: MecePlan["obligations"];
    planned: readonly string[];
    contextPlans: readonly ReturnType<typeof contextPlanCertificateRecord>[];
    partitionPlans: MecePlan["partitionPlans"];
    evaluated: readonly string[];
    evaluations: readonly AuditEvaluation[];
    aggregated: readonly string[];
    aggregation: {
        method: typeof MECE_AGGREGATION_METHOD;
        obligationIds: readonly string[];
        results: readonly MeceAggregatedResult[];
        hash: string;
    };
    statuses: readonly {
        obligationId: string;
        evaluation: "complete";
        aggregation: "complete";
        certificate: "complete";
    }[];
    requests: readonly MeceCertificateRequest[];
    usage: {
        attempts: readonly SystemOneUsageAttempt[];
        summary: ReturnType<typeof summarizeSystemOneUsage>;
    };
    integrity: {
        status: "verified";
        planHash: string;
        snapshotHash: string;
        ruleManifestHash: string;
        questionManifestHash: string;
    };
    conformance: {
        provider: SystemOneProviderModelBinding["capabilities"]["conformance"];
        localSourceByteCoverage: "complete";
        localPartitionCoverage: "verified";
        localRequestHashBinding: "verified";
    };
    readiness: SystemOneProviderModelBinding["capabilities"]["readiness"] & {
        status: "ready" | "pending-evidence" | "experimental-opt-in";
    };
    certificateHash: string;
};

const readinessFor = (binding: SystemOneProviderModelBinding) => ({
    ...structuredClone(binding.capabilities.readiness),
    status:
        binding.capabilities.readiness.eligibility === "experimental-opt-in"
            ? ("experimental-opt-in" as const)
            : binding.capabilities.readiness.validation === "self-audited"
              ? ("ready" as const)
              : ("pending-evidence" as const),
});

type AnsweredEvaluation = Extract<
    AuditEvaluation,
    { questionState: "answered" }
>;

const answeredOnly = (evaluations: readonly AuditEvaluation[]) =>
    evaluations.filter(
        (evaluation): evaluation is AnsweredEvaluation =>
            evaluation.questionState === "answered",
    );

const requestEvidenceFor = (
    plan: MecePlan,
    evaluations: readonly AnsweredEvaluation[],
): MeceCertificateRequest[] => {
    const byRequest = new Map<string, AnsweredEvaluation[]>();
    for (const evaluation of evaluations) {
        byRequest.set(evaluation.requestId, [
            ...(byRequest.get(evaluation.requestId) ?? []),
            evaluation,
        ]);
    }
    return plan.requests
        .map((request) => {
            const requestEvaluations = (
                byRequest.get(request.id) ?? []
            ).toSorted((left, right) =>
                compareStrings(left.questionId, right.questionId),
            );
            const usage = requestEvaluations[0]?.evidence.usage;
            if (usage === undefined)
                throw new Error(
                    `MECE request ${request.id} has no usage evidence.`,
                );
            return {
                id: request.id,
                plannedRequestHash: request.plannedRequestHash,
                requestHash: request.hashes.request,
                stateHash: request.hashes.state,
                questionSetHash: request.hashes.questions,
                scopeId: request.scopeId,
                partitionPlanId: request.partitionPlanId,
                partitionId: request.partitionId,
                obligationIds: request.obligationIds,
                contextPlanIds: request.contextPlanIds,
                responseHash: hashJson(
                    requestEvaluations.map(({ questionId, probability }) => ({
                        questionId,
                        probability,
                    })),
                ),
                usage,
            };
        })
        .toSorted((left, right) => compareStrings(left.id, right.id));
};

const aggregationFor = (
    plan: MecePlan,
    evaluations: readonly AnsweredEvaluation[],
) => {
    const results = aggregateMeceEvaluations(plan, evaluations);
    return {
        method: MECE_AGGREGATION_METHOD,
        obligationIds: plan.obligations
            .map(({ id }) => id)
            .toSorted(compareStrings),
        results,
        hash: hashJson(results),
    };
};

/** Certifies exact plan, context, partition, evaluation, aggregation, and request coverage. */
export const createMeceCertificate = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
): MeceCertificate => {
    assertPlanIntegrity(plan);
    if (
        plan.sourceManifest.exclusions.some(
            ({ reason }) => reason === "unsupported" || reason === "read-error",
        )
    ) {
        throw new Error(
            "MECE cannot certify unsupported or unreadable source exclusions.",
        );
    }
    const verifiedEvaluations = validateEvaluationSet(plan, evaluations);
    if (
        verifiedEvaluations.some(
            (evaluation) => evaluation.questionState !== "answered",
        )
    ) {
        throw new Error(
            "MECE cannot certify failed or unanswered evaluations.",
        );
    }
    if (
        plan.requests.some((request) => !request.admitted) ||
        plan.partitionPlans.some((partitionPlan) => !partitionPlan.admitted)
    ) {
        throw new Error(
            "MECE cannot certify a plan containing an inadmissible request.",
        );
    }
    const answeredEvaluations = answeredOnly(verifiedEvaluations);
    const obligationIds = plan.obligations
        .map(({ id }) => id)
        .toSorted(compareStrings);
    const aggregation = aggregationFor(plan, answeredEvaluations);
    exactSet(
        obligationIds,
        aggregation.results.map(({ obligationId }) => obligationId),
        "aggregated obligation IDs",
    );
    const requestEvidence = requestEvidenceFor(plan, answeredEvaluations);
    const usageAttempts = requestEvidence.flatMap(({ usage }) => usage);
    const usageSummary = summarizeSystemOneUsage(usageAttempts);
    for (const totals of Object.values(usageSummary.totalsByUnit)) {
        if (
            !Number.isSafeInteger(totals.input) ||
            !Number.isSafeInteger(totals.output)
        ) {
            throw new Error("MECE usage totals exceed the safe integer range.");
        }
    }
    const statuses = obligationIds.map((id) => ({
        obligationId: id,
        evaluation: "complete" as const,
        aggregation: "complete" as const,
        certificate: "complete" as const,
    }));
    const conformance = {
        provider: structuredClone(plan.binding.capabilities.conformance),
        localSourceByteCoverage: "complete" as const,
        localPartitionCoverage: "verified" as const,
        localRequestHashBinding: "verified" as const,
    };
    const readiness = readinessFor(plan.binding);
    const body = {
        version: 2 as const,
        planId: plan.id,
        planHash: plan.planHash,
        snapshotHash: plan.snapshotHash,
        ruleManifestHash: plan.ruleManifestHash,
        questionManifestHash: plan.questionManifestHash,
        snapshotManifest: plan.sourceManifest,
        ruleManifest: plan.ruleManifest,
        questionDefinitions: plan.questionDefinitions,
        obligations: plan.obligations,
        planned: obligationIds,
        contextPlans: plan.contextPlans.map(contextPlanCertificateRecord),
        partitionPlans: plan.partitionPlans,
        evaluated: obligationIds,
        evaluations: verifiedEvaluations.map(evaluationPayload),
        aggregated: obligationIds,
        aggregation,
        statuses,
        requests: requestEvidence,
        usage: {
            attempts: usageAttempts,
            summary: usageSummary,
        },
        integrity: {
            status: "verified" as const,
            planHash: plan.planHash,
            snapshotHash: plan.snapshotHash,
            ruleManifestHash: plan.ruleManifestHash,
            questionManifestHash: plan.questionManifestHash,
        },
        conformance,
        readiness,
    };
    const certificate = deepFreeze({
        ...body,
        certificateHash: hashJson(body),
    });
    if (!verifyMeceCertificate(plan, certificate)) {
        throw new Error("MECE certificate failed internal verification.");
    }
    return certificate;
};

/** Verifies a certificate against its immutable plan and all recorded internal bindings. */
export const verifyMeceCertificate = (
    plan: MecePlan,
    certificate: MeceCertificate,
): boolean => {
    try {
        assertPlanIntegrity(plan);
        const { certificateHash, ...body } = certificate;
        if (
            hashJson(body) !== certificateHash ||
            certificate.planId !== plan.id ||
            certificate.planHash !== plan.planHash ||
            certificate.snapshotHash !== plan.snapshotHash ||
            certificate.ruleManifestHash !== plan.ruleManifestHash ||
            certificate.questionManifestHash !== plan.questionManifestHash ||
            hashJson(certificate.snapshotManifest) !==
                hashJson(plan.sourceManifest) ||
            hashJson(certificate.ruleManifest) !==
                hashJson(plan.ruleManifest) ||
            hashJson(certificate.questionDefinitions) !==
                hashJson(plan.questionDefinitions) ||
            hashJson(certificate.obligations) !== hashJson(plan.obligations) ||
            certificate.integrity.status !== "verified" ||
            certificate.integrity.planHash !== plan.planHash ||
            certificate.integrity.snapshotHash !== plan.snapshotHash ||
            certificate.integrity.ruleManifestHash !== plan.ruleManifestHash ||
            certificate.integrity.questionManifestHash !==
                plan.questionManifestHash ||
            certificate.evaluations.some(({ status }) => status === "ERROR")
        ) {
            return false;
        }
        const verifiedEvaluations = validateEvaluationSet(
            plan,
            certificate.evaluations,
        );
        if (
            verifiedEvaluations.some(
                (evaluation) => evaluation.questionState !== "answered",
            )
        ) {
            return false;
        }
        const evaluations = answeredOnly(verifiedEvaluations);
        const obligationIds = plan.obligations
            .map(({ id }) => id)
            .toSorted(compareStrings);
        exactSet(obligationIds, certificate.planned, "certificate planned IDs");
        exactSet(
            obligationIds,
            certificate.evaluated,
            "certificate evaluated IDs",
        );
        exactSet(
            obligationIds,
            certificate.aggregated,
            "certificate aggregated IDs",
        );
        exactSet(
            obligationIds,
            certificate.aggregation.obligationIds,
            "certificate aggregation IDs",
        );
        exactSet(
            obligationIds,
            certificate.statuses.map(({ obligationId }) => obligationId),
            "certificate lifecycle IDs",
        );
        if (
            hashJson(certificate.aggregation) !==
                hashJson(aggregationFor(plan, evaluations)) ||
            certificate.aggregation.hash !==
                hashJson(certificate.aggregation.results) ||
            hashJson(certificate.contextPlans) !==
                hashJson(plan.contextPlans.map(contextPlanCertificateRecord)) ||
            hashJson(certificate.partitionPlans) !==
                hashJson(plan.partitionPlans)
        ) {
            return false;
        }
        const expectedRequests = requestEvidenceFor(plan, evaluations);
        if (hashJson(certificate.requests) !== hashJson(expectedRequests))
            return false;
        const attempts = expectedRequests.flatMap(({ usage }) => usage);
        if (
            hashJson(certificate.usage.attempts) !== hashJson(attempts) ||
            hashJson(certificate.usage.summary) !==
                hashJson(summarizeSystemOneUsage(attempts))
        ) {
            return false;
        }
        return (
            certificate.statuses.every(
                (status) =>
                    status.evaluation === "complete" &&
                    status.aggregation === "complete" &&
                    status.certificate === "complete",
            ) &&
            hashJson(certificate.conformance.provider) ===
                hashJson(plan.binding.capabilities.conformance) &&
            certificate.conformance.localSourceByteCoverage === "complete" &&
            certificate.conformance.localPartitionCoverage === "verified" &&
            certificate.conformance.localRequestHashBinding === "verified" &&
            hashJson(certificate.readiness) ===
                hashJson(readinessFor(plan.binding))
        );
    } catch {
        return false;
    }
};
