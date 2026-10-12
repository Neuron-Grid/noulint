import { classify } from "@/src/review/analysis.ts";
import { fail } from "@/src/review/audit/integrity.ts";
import type { AuditObligation, AuditPlan } from "@/src/review/audit/plan.ts";
import {
    compareStrings,
    deepFreeze,
    hashJson,
} from "@/src/review/audit/value.ts";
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

/** The first received identifier that is unknown or repeated, in received order. */
const firstObligationIssue = (
    expectedIds: ReadonlySet<string>,
    received: readonly string[],
) =>
    received
        .map((id, index) => {
            if (!expectedIds.has(id))
                return "an unknown obligation identifier was supplied.";
            return received.indexOf(id) === index
                ? null
                : "an obligation identifier was supplied more than once.";
        })
        .find((issue) => issue !== null);

const validateExactObligations = (
    expected: readonly AuditObligation[],
    received: readonly string[],
    phase: "evaluation" | "aggregation" | "request-evidence",
) => {
    const expectedIds = new Set(expected.map(({ id }) => id));
    const issue = firstObligationIssue(expectedIds, received);
    if (issue !== undefined) fail(phase, issue);
    if (new Set(received).size !== expectedIds.size) {
        fail(phase, "one or more planned obligations are missing.");
    }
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
    validateExactObligations(
        plan.obligations,
        records.map(({ obligationId }) => obligationId),
        "aggregation",
    );

    for (const { probability, status } of records) {
        const validProbability =
            Number.isFinite(probability) &&
            probability >= 0 &&
            probability <= 1;
        if (!validProbability || status !== classify(probability)) {
            fail(
                "aggregation",
                "an aggregated probability or status is invalid.",
            );
        }
    }

    return records.sort((left, right) =>
        compareStrings(left.obligationId, right.obligationId),
    );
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
const copyUsageEntry = (entry: UsageEntry): UsageEntry => {
    if (
        typeof entry.stage !== "string" ||
        entry.stage.trim().length === 0 ||
        (entry.kind !== undefined &&
            entry.kind !== "evaluation" &&
            entry.kind !== "integrity")
    ) {
        fail("request-evidence", INVALID_USAGE);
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
            fail("request-evidence", INVALID_USAGE);
        }
        return { ...common, status: entry.status };
    }
    if (!isTokenCount(entry.inputTokens) || !isTokenCount(entry.outputTokens)) {
        fail("request-evidence", INVALID_USAGE);
    }
    return {
        ...common,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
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
const copyRequestEvidence = (
    request: AuditRequestEvidence,
): AuditRequestEvidence => {
    if (!hasVerifiedIdentity(request)) {
        fail(
            "request-evidence",
            "request evidence is incomplete or has invalid hashes.",
        );
    }
    const usage = request.usage.map(copyUsageEntry);
    try {
        reviewUsageForEvidence({ usage });
    } catch {
        fail(
            "request-evidence",
            "request usage evidence cannot identify a safe adopted evaluation total.",
        );
    }
    return {
        requestHash: request.requestHash,
        sourceHash: request.sourceHash,
        questionSetHash: request.questionSetHash,
        integrityStatus: request.integrityStatus,
        method: request.method,
        usage,
        obligationIds: [...request.obligationIds],
    };
};

const copyAndValidateEvidence = (requests: readonly AuditRequestEvidence[]) => {
    if (requests.length === 0) {
        fail("request-evidence", "at least one verified request is required.");
    }
    return requests.map(copyRequestEvidence);
};

/** The summed usage of every verified request; an unsafe total fails the request evidence. */
const totalRequestUsage = (requests: readonly AuditRequestEvidence[]) => {
    try {
        return requests.reduce(
            (total, request) =>
                addReviewUsageBreakdowns(
                    total,
                    reviewUsageForEvidence(request),
                ),
            emptyReviewUsageBreakdown(),
        );
    } catch {
        return fail(
            "request-evidence",
            "request usage totals exceed the safe integer range.",
        );
    }
};

/**
 * Certifies exact evaluation, aggregation, and request-evidence coverage for every obligation.
 * Aggregated probabilities must be finite, within `[0, 1]`, and match their classified statuses.
 */
export const createAuditCertificate = (
    plan: AuditPlan,
    evaluated: readonly string[],
    aggregated: readonly string[],
    requests: readonly AuditRequestEvidence[],
    aggregatedResults: readonly AuditAggregatedResult[],
) => {
    validateExactObligations(plan.obligations, evaluated, "evaluation");
    validateExactObligations(plan.obligations, aggregated, "aggregation");
    const resultRecords = validateAggregatedResults(plan, aggregatedResults);
    const verifiedRequests = copyAndValidateEvidence(requests);
    validateExactObligations(
        plan.obligations,
        verifiedRequests.flatMap(({ obligationIds }) => obligationIds),
        "request-evidence",
    );
    const usageBreakdown = totalRequestUsage(verifiedRequests);
    const evaluatedIds = [...evaluated].sort(compareStrings);
    const aggregatedIds = [...aggregated].sort(compareStrings);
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
