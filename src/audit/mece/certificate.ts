import { compareStrings, hashJson } from "@/src/audit/coverage/value.ts";
import { deepFreeze } from "@/src/audit/immutable.ts";
import {
    aggregateMeceEvaluations,
    MECE_AGGREGATION_METHOD,
    type MeceAggregatedResult,
} from "@/src/audit/mece/aggregation.ts";
import {
    type AuditEvaluation,
    evaluationPayload,
    validateEvaluationSet,
} from "@/src/audit/mece/evaluation-evidence.ts";
import { exactSet } from "@/src/audit/mece/identifiers.ts";
import type { MecePlan } from "@/src/audit/mece/plan.ts";
import { assertPlanIntegrity } from "@/src/audit/mece/plan-integrity.ts";
import type { SourceManifest } from "@/src/audit/mece/source-manifest.ts";
import type {
    SystemOneProviderModelBinding,
    SystemOneUsageAttempt,
} from "@/src/audit/system-one/model.ts";
import { customSystemOneBindingFailure } from "@/src/audit/system-one/provider-definition.ts";
import {
    checkSystemOneUsage,
    type summarizeSystemOneUsage,
} from "@/src/audit/system-one-usage.ts";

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

type MeceCertificateBody = {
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

export type MeceCertificate =
    | (MeceCertificateBody & { version: 2 })
    | (MeceCertificateBody & {
          version: 3;
          binding: SystemOneProviderModelBinding;
      });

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

/** One request's certificate record: its planned identity, answer hash, and usage. */
const certificateRequestRecord = (
    request: MecePlan["requests"][number],
    evaluations: readonly AnsweredEvaluation[],
): MeceCertificateRequest => {
    const answered = evaluations.toSorted((left, right) =>
        compareStrings(left.questionId, right.questionId),
    );
    const usage = answered[0]?.evidence.usage;
    if (usage === undefined)
        throw new Error(`MECE request ${request.id} has no usage evidence.`);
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
            answered.map(({ questionId, probability }) => ({
                questionId,
                probability,
            })),
        ),
        usage,
    };
};

const requestEvidenceFor = (
    plan: MecePlan,
    evaluations: readonly AnsweredEvaluation[],
): MeceCertificateRequest[] => {
    const byRequest = Map.groupBy(evaluations, ({ requestId }) => requestId);
    return plan.requests
        .map((request) =>
            certificateRequestRecord(request, byRequest.get(request.id) ?? []),
        )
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

/**
 * Only a fully answered, admitted plan over supported sources can be certified.
 * Returns the validated evaluations, all of them answered.
 */
const certifiableEvaluations = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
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
    return verifiedEvaluations;
};

/** Usage attempts in request order and their validated per-unit summary. */
const usageEvidenceFor = (
    requestEvidence: readonly MeceCertificateRequest[],
) => {
    const attempts = requestEvidence.flatMap(({ usage }) => usage);
    const result = checkSystemOneUsage(attempts);
    if (result.kind === "invalid") throw new Error(result.message);
    return { attempts, summary: result.value };
};

const completeStatuses = (obligationIds: readonly string[]) =>
    obligationIds.map((id) => ({
        obligationId: id,
        evaluation: "complete" as const,
        aggregation: "complete" as const,
        certificate: "complete" as const,
    }));

const localConformanceFor = (plan: MecePlan) => ({
    provider: structuredClone(plan.binding.capabilities.conformance),
    localSourceByteCoverage: "complete" as const,
    localPartitionCoverage: "verified" as const,
    localRequestHashBinding: "verified" as const,
});

const certificateBodyFor = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
    obligationIds: readonly string[],
    evidence: {
        readonly aggregation: ReturnType<typeof aggregationFor>;
        readonly requests: readonly MeceCertificateRequest[];
        readonly usage: ReturnType<typeof usageEvidenceFor>;
    },
) => ({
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
    evaluations: evaluations.map(evaluationPayload),
    aggregated: obligationIds,
    aggregation: evidence.aggregation,
    statuses: completeStatuses(obligationIds),
    requests: evidence.requests,
    usage: evidence.usage,
    integrity: {
        status: "verified" as const,
        planHash: plan.planHash,
        snapshotHash: plan.snapshotHash,
        ruleManifestHash: plan.ruleManifestHash,
        questionManifestHash: plan.questionManifestHash,
    },
    conformance: localConformanceFor(plan),
    readiness: readinessFor(plan.binding),
});

/** Certifies exact plan, context, partition, evaluation, aggregation, and request coverage. */
export const createMeceCertificate = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
): MeceCertificate => {
    const verifiedEvaluations = certifiableEvaluations(plan, evaluations);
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
    const usage = usageEvidenceFor(requestEvidence);
    const evidence = {
        aggregation,
        requests: requestEvidence,
        usage,
    };
    const baseBody = certificateBodyFor(
        plan,
        verifiedEvaluations,
        obligationIds,
        evidence,
    );
    const body =
        plan.binding.definition === undefined
            ? baseBody
            : {
                  ...baseBody,
                  version: 3 as const,
                  binding: structuredClone(plan.binding),
              };
    const certificate = deepFreeze({
        ...body,
        certificateHash: hashJson(body),
    });
    const mismatch = meceCertificateMismatch(plan, certificate);
    if (mismatch !== null) {
        throw new Error(
            `MECE certificate failed internal verification: ${mismatch}`,
        );
    }
    return certificate;
};

type CertificateCheck = string | null;
type Checked<T> = { value: T } | { failure: string };

/** Runs an assertion-style computation, returning its value or its failure message. */
const checked = <T>(compute: () => T): Checked<T> => {
    try {
        return { value: compute() };
    } catch (error) {
        return {
            failure: error instanceof Error ? error.message : String(error),
        };
    }
};

const mismatchOf = (result: Checked<CertificateCheck>): CertificateCheck =>
    "failure" in result ? result.failure : result.value;

/** The certificate's own hash, identities, manifests, and integrity record must bind the plan. */
const identityMismatch = (
    plan: MecePlan,
    certificate: MeceCertificate,
): CertificateCheck => {
    const { certificateHash, ...body } = certificate;
    const bindingFailure = customSystemOneBindingFailure(plan.binding);
    const versionMatches =
        plan.binding.definition === undefined
            ? certificate.version === 2 && !("binding" in certificate)
            : certificate.version === 3 &&
              Object.hasOwn(certificate, "binding") &&
              bindingFailure === null &&
              hashJson(certificate.binding) === hashJson(plan.binding);
    return hashJson(body) !== certificateHash ||
        !versionMatches ||
        certificate.planId !== plan.id ||
        certificate.planHash !== plan.planHash ||
        certificate.snapshotHash !== plan.snapshotHash ||
        certificate.ruleManifestHash !== plan.ruleManifestHash ||
        certificate.questionManifestHash !== plan.questionManifestHash ||
        hashJson(certificate.snapshotManifest) !==
            hashJson(plan.sourceManifest) ||
        hashJson(certificate.ruleManifest) !== hashJson(plan.ruleManifest) ||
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
        ? "MECE certificate identity does not bind its plan."
        : null;
};

/** Every lifecycle stage must list exactly the plan's obligations. */
const lifecycleMismatch = (
    obligationIds: readonly string[],
    certificate: MeceCertificate,
): CertificateCheck =>
    mismatchOf(
        checked(() => {
            exactSet(
                obligationIds,
                certificate.planned,
                "certificate planned IDs",
            );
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
            return null;
        }),
    );

/** Aggregation, context and partition records, requests, and usage must re-derive exactly. */
const evidenceMismatch = (
    plan: MecePlan,
    certificate: MeceCertificate,
    evaluations: readonly AnsweredEvaluation[],
): CertificateCheck => {
    if (
        hashJson(certificate.aggregation) !==
            hashJson(aggregationFor(plan, evaluations)) ||
        certificate.aggregation.hash !==
            hashJson(certificate.aggregation.results) ||
        hashJson(certificate.contextPlans) !==
            hashJson(plan.contextPlans.map(contextPlanCertificateRecord)) ||
        hashJson(certificate.partitionPlans) !== hashJson(plan.partitionPlans)
    ) {
        return "MECE certificate aggregation or plan records do not re-derive.";
    }
    const expectedRequests = requestEvidenceFor(plan, evaluations);
    const attempts = expectedRequests.flatMap(({ usage }) => usage);
    if (
        hashJson(certificate.requests) !== hashJson(expectedRequests) ||
        hashJson(certificate.usage.attempts) !== hashJson(attempts)
    ) {
        return "MECE certificate request or usage evidence does not re-derive.";
    }
    const usage = checkSystemOneUsage(attempts);
    if (usage.kind === "invalid") return usage.message;
    return hashJson(certificate.usage.summary) !== hashJson(usage.value)
        ? "MECE certificate request or usage evidence does not re-derive."
        : null;
};

/** Every obligation is complete, and conformance and readiness match the binding. */
const completionMismatch = (
    plan: MecePlan,
    certificate: MeceCertificate,
): CertificateCheck =>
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
    hashJson(certificate.readiness) === hashJson(readinessFor(plan.binding))
        ? null
        : "MECE certificate completion, conformance, or readiness does not match.";

/**
 * Returns the first way a certificate fails to match its immutable plan and
 * recorded internal bindings, or `null` when every check passes. A malformed
 * certificate is reported as a mismatch rather than thrown.
 */
export const meceCertificateMismatch = (
    plan: MecePlan,
    certificate: MeceCertificate,
): CertificateCheck => {
    const integrity = checked(() => assertPlanIntegrity(plan));
    if ("failure" in integrity) return integrity.failure;
    const identity = mismatchOf(
        checked(() => identityMismatch(plan, certificate)),
    );
    if (identity !== null) return identity;
    const evaluations = checked(() =>
        validateEvaluationSet(plan, certificate.evaluations),
    );
    if ("failure" in evaluations) return evaluations.failure;
    if (
        evaluations.value.some(
            (evaluation) => evaluation.questionState !== "answered",
        )
    ) {
        return "MECE certificate contains an unanswered evaluation.";
    }
    const obligationIds = plan.obligations
        .map(({ id }) => id)
        .toSorted(compareStrings);
    return mismatchOf(
        checked(
            () =>
                lifecycleMismatch(obligationIds, certificate) ??
                evidenceMismatch(
                    plan,
                    certificate,
                    answeredOnly(evaluations.value),
                ) ??
                completionMismatch(plan, certificate),
        ),
    );
};

/** Verifies a certificate against its immutable plan and all recorded internal bindings. */
export const verifyMeceCertificate = (
    plan: MecePlan,
    certificate: MeceCertificate,
): boolean => meceCertificateMismatch(plan, certificate) === null;

/** Serializes a bundle of verified certificates; a changed or unverified certificate throws. */
export const certificateBundleBytes = (
    certificates: readonly MeceCertificate[],
) => {
    if (certificates.length === 0)
        throw new Error("No completed audit certificates to publish.");
    for (const certificate of certificates) {
        const { certificateHash, ...body } = certificate;
        if (
            certificateHash !== hashJson(body) ||
            certificate.integrity.status !== "verified"
        ) {
            throw new Error("Certificate bundle changed before publication.");
        }
    }
    const body = {
        version: 1,
        kind: "noulint-mece-certificates",
        certificates,
    };
    return `${JSON.stringify({ ...body, bundleHash: hashJson(body) }, null, 2)}\n`;
};
