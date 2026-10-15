import { classify } from "@/src/review/analysis.ts";
import {
    assertCheck,
    failedCheck,
    firstFailedCheck,
    PASSED,
} from "@/src/review/audit/integrity.ts";
import type { AuditObligation, AuditPlan } from "@/src/review/audit/plan.ts";
import { compareStrings, hashJson } from "@/src/review/audit/value.ts";
import { deepFreeze } from "@/src/review/immutable.ts";
import {
    addReviewUsageBreakdowns,
    emptyReviewUsageBreakdown,
    reviewUsageForEvidence,
} from "@/src/review/usage.ts";
import type { ReviewStatus } from "@/src/type/review/outcome.ts";
import type { DecisionEvidence as ReviewDecisionEvidence } from "@/src/type/review/response.ts";

/** One aggregated answer, tied to its planned obligation. */
export type AuditAggregatedResult = {
    obligationId: string;
    probability: number;
    status: ReviewStatus;
};

/** Request evidence bound to the obligations evaluated by that request. */
export type AuditRequestEvidence = ReviewDecisionEvidence & {
    obligationIds: readonly string[];
};

const validateExactObligations = (
    expected: readonly AuditObligation[],
    received: readonly string[],
    phase: "evaluation" | "aggregation" | "request-evidence",
) => {
    const expectedIds = new Set(expected.map(({ id }) => id));
    const identitiesCheck = firstFailedCheck(
        received.map((id, index) => () => {
            if (!expectedIds.has(id))
                return failedCheck(
                    phase,
                    "an unknown obligation identifier was supplied.",
                );
            return received.indexOf(id) === index
                ? PASSED
                : failedCheck(
                      phase,
                      "an obligation identifier was supplied more than once.",
                  );
        }),
    );
    if (!identitiesCheck.ok) return identitiesCheck;
    if (new Set(received).size !== expectedIds.size) {
        return failedCheck(
            phase,
            "one or more planned obligations are missing.",
        );
    }
    return PASSED;
};

const validHash = (value: string) => /^[0-9a-f]{64}$/.test(value);

const validateAggregatedResults = (
    plan: AuditPlan,
    results: readonly AuditAggregatedResult[],
) => {
    const records = results.map(({ obligationId, probability, status }) => ({
        obligationId,
        probability,
        status,
    }));
    const obligationsCheck = validateExactObligations(
        plan.obligations,
        records.map(({ obligationId }) => obligationId),
        "aggregation",
    );
    if (!obligationsCheck.ok) return obligationsCheck;

    for (const { probability, status } of records) {
        const validProbability =
            Number.isFinite(probability) &&
            probability >= 0 &&
            probability <= 1;
        if (!validProbability || status !== classify(probability)) {
            return failedCheck(
                "aggregation",
                "an aggregated probability or status is invalid.",
            );
        }
    }

    return {
        ok: true as const,
        value: records.sort((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        ),
    };
};

type UsageEntry = AuditRequestEvidence["usage"][number];

const INVALID_USAGE = "request usage evidence is invalid.";

const isHttpStatus = (status: number) =>
    Number.isSafeInteger(status) &&
    (status === 0 || status >= 100) &&
    status <= 599;

const isTokenCount = (count: number) =>
    Number.isSafeInteger(count) && count >= 0;

/** Copies one usage entry: a stage, an optional kind, and either an HTTP status or token counts. */
const copyUsageEntry = (entry: UsageEntry) => {
    if (
        typeof entry.stage !== "string" ||
        entry.stage.trim().length === 0 ||
        (entry.kind !== undefined &&
            entry.kind !== "evaluation" &&
            entry.kind !== "integrity")
    ) {
        return failedCheck("request-evidence", INVALID_USAGE);
    }
    const common = {
        stage: entry.stage,
        ...(entry.kind === undefined ? {} : { kind: entry.kind }),
    };
    if ("status" in entry) {
        if (
            !isHttpStatus(entry.status) ||
            "inputTokens" in entry ||
            "outputTokens" in entry
        ) {
            return failedCheck("request-evidence", INVALID_USAGE);
        }
        return {
            ok: true as const,
            value: { ...common, status: entry.status },
        };
    }
    if (!isTokenCount(entry.inputTokens) || !isTokenCount(entry.outputTokens)) {
        return failedCheck("request-evidence", INVALID_USAGE);
    }
    return {
        ok: true as const,
        value: {
            ...common,
            inputTokens: entry.inputTokens,
            outputTokens: entry.outputTokens,
        },
    };
};

const hasVerifiedIdentity = (request: AuditRequestEvidence) =>
    validHash(request.requestHash) &&
    validHash(request.sourceHash) &&
    validHash(request.questionSetHash) &&
    request.integrityStatus === "verified" &&
    request.method.trim().length > 0 &&
    request.obligationIds.length > 0;

/** Copies one verified request with validated usage that identifies a safe adopted total. */
const copyRequestEvidence = (request: AuditRequestEvidence) => {
    if (!hasVerifiedIdentity(request)) {
        return failedCheck(
            "request-evidence",
            "request evidence is incomplete or has invalid hashes.",
        );
    }
    const usage: UsageEntry[] = [];
    for (const entry of request.usage) {
        const copied = copyUsageEntry(entry);
        if (!copied.ok) return copied;
        usage.push(copied.value);
    }
    try {
        reviewUsageForEvidence({ usage });
    } catch {
        return failedCheck(
            "request-evidence",
            "request usage evidence cannot identify a safe adopted evaluation total.",
        );
    }
    return {
        ok: true as const,
        value: {
            requestHash: request.requestHash,
            sourceHash: request.sourceHash,
            questionSetHash: request.questionSetHash,
            integrityStatus: request.integrityStatus,
            method: request.method,
            usage,
            obligationIds: [...request.obligationIds],
        },
    };
};

const copyAndValidateEvidence = (requests: readonly AuditRequestEvidence[]) => {
    if (requests.length === 0) {
        return failedCheck(
            "request-evidence",
            "at least one verified request is required.",
        );
    }
    const copiedRequests: AuditRequestEvidence[] = [];
    for (const request of requests) {
        const copied = copyRequestEvidence(request);
        if (!copied.ok) return copied;
        copiedRequests.push(copied.value);
    }
    return { ok: true as const, value: copiedRequests };
};

/** The summed usage of every verified request; an unsafe total fails the request evidence. */
const totalRequestUsage = (requests: readonly AuditRequestEvidence[]) => {
    try {
        return {
            ok: true as const,
            value: requests.reduce(
                (total, request) =>
                    addReviewUsageBreakdowns(
                        total,
                        reviewUsageForEvidence(request),
                    ),
                emptyReviewUsageBreakdown(),
            ),
        };
    } catch {
        return failedCheck(
            "request-evidence",
            "request usage totals exceed the safe integer range.",
        );
    }
};

type CertificateEvidence = Readonly<{
    evaluated: readonly string[];
    aggregated: readonly string[];
    requests: readonly AuditRequestEvidence[];
    aggregatedResults: readonly AuditAggregatedResult[];
}>;

const prepareCertificateData = (
    plan: AuditPlan,
    evidence: CertificateEvidence,
) => {
    const coverageCheck = firstFailedCheck([
        () =>
            validateExactObligations(
                plan.obligations,
                evidence.evaluated,
                "evaluation",
            ),
        () =>
            validateExactObligations(
                plan.obligations,
                evidence.aggregated,
                "aggregation",
            ),
    ]);
    if (!coverageCheck.ok) return coverageCheck;

    const resultRecords = validateAggregatedResults(
        plan,
        evidence.aggregatedResults,
    );
    if (!resultRecords.ok) return resultRecords;

    const verifiedRequests = copyAndValidateEvidence(evidence.requests);
    if (!verifiedRequests.ok) return verifiedRequests;

    const requestCoverageCheck = validateExactObligations(
        plan.obligations,
        verifiedRequests.value.flatMap(({ obligationIds }) => obligationIds),
        "request-evidence",
    );
    if (!requestCoverageCheck.ok) return requestCoverageCheck;

    const usageBreakdown = totalRequestUsage(verifiedRequests.value);
    if (!usageBreakdown.ok) return usageBreakdown;

    return {
        ok: true as const,
        value: {
            resultRecords: resultRecords.value,
            verifiedRequests: verifiedRequests.value,
            usageBreakdown: usageBreakdown.value,
        },
    };
};

/**
 * Certifies exact evaluation, aggregation, and request-evidence coverage for every obligation.
 * Aggregated probabilities must be finite, within `[0, 1]`, and match their classified statuses.
 * @param plan Immutable audit plan to certify.
 * @param evidence Evaluation, aggregation, and request evidence for the plan.
 */
export const createAuditCertificate = (
    plan: AuditPlan,
    evidence: CertificateEvidence,
) => {
    const prepared = prepareCertificateData(plan, evidence);
    assertCheck(prepared);
    const { resultRecords, verifiedRequests, usageBreakdown } = prepared.value;
    const evaluatedIds = [...evidence.evaluated].sort(compareStrings);
    const aggregatedIds = [...evidence.aggregated].sort(compareStrings);
    const statuses = plan.obligations
        .map(({ id }) => ({
            id,
            evaluation: "complete" as const,
            aggregation: "complete" as const,
        }))
        .sort((left, right) => compareStrings(left.id, right.id));

    return deepFreeze({
        snapshotHash: plan.snapshotHash,
        ruleManifestHash: plan.ruleManifestHash,
        auditPlanHash: plan.auditPlanHash,
        snapshot: plan.snapshot,
        // Detail instructions contain candidate source. Certificates retain only
        // rule identity and hashes, not those instructions or criteria bodies.
        rules: plan.rules.map(({ id, version, applicability, ruleHash }) => ({
            id,
            version,
            applicability,
            ruleHash,
        })),
        ruleScopes: plan.ruleScopes,
        obligations: plan.obligations,
        evaluated: evaluatedIds,
        aggregated: aggregatedIds,
        aggregatedResults: resultRecords,
        evaluationStatus: "complete" as const,
        aggregationStatus: "complete" as const,
        statuses,
        requests: verifiedRequests,
        usageBreakdown,
        aggregationHash: hashJson(resultRecords),
    });
};
