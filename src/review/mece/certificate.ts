import {
    compareStrings,
    deepFreeze,
    hashJson,
} from "@/src/review/audit-value.ts";
import { summarizeSystemOneUsage } from "@/src/review/capabilities.ts";
import type { ReviewStatus } from "@/src/type/review/outcome.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneUsageAttempt,
} from "@/src/type/review/system-one.ts";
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
    obligationIds: readonly string[];
    contextPlanIds: readonly string[];
    usage: readonly SystemOneUsageAttempt[];
};

export type MeceCertificate = {
    version: 1;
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
    evaluated: readonly string[];
    evaluations: readonly AuditEvaluation[];
    aggregated: readonly string[];
    aggregation: {
        method: "one-answer-per-obligation";
        obligationIds: readonly string[];
        results: readonly {
            obligationId: string;
            probability: number;
            status: ReviewStatus;
        }[];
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

/** Certifies exact plan, context, evaluation, aggregation, and request coverage. */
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
        plan.contextPlans.some(
            (contextPlan) => !contextPlan.capability.admitted,
        )
    ) {
        throw new Error(
            "MECE cannot certify a plan containing an inadmissible request.",
        );
    }
    const answeredEvaluations = verifiedEvaluations.filter(
        (
            evaluation,
        ): evaluation is Extract<
            AuditEvaluation,
            { questionState: "answered" }
        > => evaluation.questionState === "answered",
    );
    const obligationIds = plan.obligations
        .map(({ id }) => id)
        .toSorted(compareStrings);
    const aggregatedResults = answeredEvaluations
        .map((evaluation) => ({
            obligationId: evaluation.obligationId,
            probability: evaluation.probability,
            status: evaluation.status,
        }))
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        );
    exactSet(
        obligationIds,
        aggregatedResults.map(({ obligationId }) => obligationId),
        "aggregated obligation IDs",
    );
    const requestEvidence = plan.requests
        .map((request) => {
            const requestEvaluations = verifiedEvaluations.filter(
                ({ requestId }) => requestId === request.id,
            );
            const attempts = requestEvaluations[0]?.evidence.usage;
            if (attempts === undefined)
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
                obligationIds: request.obligationIds,
                contextPlanIds: request.contextPlanIds,
                usage: attempts,
            };
        })
        .toSorted((left, right) => compareStrings(left.id, right.id));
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
    const aggregation = {
        method: "one-answer-per-obligation" as const,
        obligationIds,
        results: aggregatedResults,
        hash: hashJson(aggregatedResults),
    };
    const conformance = {
        provider: structuredClone(plan.binding.capabilities.conformance),
        localSourceByteCoverage: "complete" as const,
        localRequestHashBinding: "verified" as const,
    };
    const readiness = readinessFor(plan.binding);
    const body = {
        version: 1 as const,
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
        const evaluations = verifiedEvaluations.filter(
            (
                evaluation,
            ): evaluation is Extract<
                AuditEvaluation,
                { questionState: "answered" }
            > => evaluation.questionState === "answered",
        );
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
        const expectedAggregation = evaluations
            .map((evaluation) => ({
                obligationId: evaluation.obligationId,
                probability: evaluation.probability,
                status: evaluation.status,
            }))
            .toSorted((left, right) =>
                compareStrings(left.obligationId, right.obligationId),
            );
        if (
            certificate.aggregation.method !== "one-answer-per-obligation" ||
            hashJson(certificate.aggregation.results) !==
                hashJson(expectedAggregation) ||
            certificate.aggregation.hash !== hashJson(expectedAggregation) ||
            hashJson(certificate.contextPlans) !==
                hashJson(plan.contextPlans.map(contextPlanCertificateRecord))
        ) {
            return false;
        }
        const expectedRequests = plan.requests
            .map((request) => {
                const requestEvaluations = evaluations.filter(
                    ({ requestId }) => requestId === request.id,
                );
                const usage = requestEvaluations[0]?.evidence.usage;
                if (usage === undefined)
                    throw new Error(
                        "MECE certificate request has no evaluations.",
                    );
                return {
                    id: request.id,
                    plannedRequestHash: request.plannedRequestHash,
                    requestHash: request.hashes.request,
                    stateHash: request.hashes.state,
                    questionSetHash: request.hashes.questions,
                    scopeId: request.scopeId,
                    obligationIds: request.obligationIds,
                    contextPlanIds: request.contextPlanIds,
                    usage,
                };
            })
            .toSorted((left, right) => compareStrings(left.id, right.id));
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
            certificate.conformance.localRequestHashBinding === "verified" &&
            hashJson(certificate.readiness) ===
                hashJson(readinessFor(plan.binding))
        );
    } catch {
        return false;
    }
};
