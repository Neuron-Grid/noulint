import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import type {
    ReviewUsageBreakdown,
    ReviewUsageObservation,
    ReviewUsageTotals,
} from "@/src/audit/usage-model.ts";

const EVALUATION_STAGES: ReadonlySet<string> = new Set([
    "actual-1",
    "actual",
    "review",
]);

type UsageResult<Value> =
    | { kind: "valid"; value: Value }
    | { kind: "invalid"; error: Error };

const valid = <Value>(value: Value) => ({ kind: "valid", value }) as const;
const invalid = (error: Error) => ({ kind: "invalid", error }) as const;

const atPublicBoundary = <Value>(result: UsageResult<Value>) => {
    if (result.kind === "invalid") throw result.error;
    return result.value;
};

const emptyTotals = () => ({
    requests: 0,
    input_tokens: 0,
    output_tokens: 0,
});

const unknownUsageRequestsFor = (totals: ReviewUsageTotals) =>
    totals.unknownUsageRequests ?? 0;

const includeUnknownUsageRequests = (
    totals: ReviewUsageTotals,
    unknownUsageRequests: number,
) =>
    unknownUsageRequests === 0 ? totals : { ...totals, unknownUsageRequests };

export const emptyReviewUsageBreakdown = () => ({
    evaluation: emptyTotals(),
    integrity: emptyTotals(),
});

const addSafeIntegers = (left: number, right: number) => {
    const sum = left + right;
    if (!Number.isSafeInteger(sum) || sum < 0) {
        return invalid(
            new RangeError(
                "Review usage totals exceed the safe integer range.",
            ),
        );
    }
    return valid(sum);
};

const validateTotals = (totals: ReviewUsageTotals) => {
    const values = [
        totals.requests,
        totals.input_tokens,
        totals.output_tokens,
        ...(totals.unknownUsageRequests === undefined
            ? []
            : [totals.unknownUsageRequests]),
    ];
    if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) {
        return invalid(
            new Error(
                "Review usage values must be non-negative safe integers.",
            ),
        );
    }
    return valid(undefined);
};

/** Adds two validated totals of one usage kind. */
const addUsageTotals = (left: ReviewUsageTotals, right: ReviewUsageTotals) => {
    const requests = addSafeIntegers(left.requests, right.requests);
    if (requests.kind === "invalid") return requests;
    const inputTokens = addSafeIntegers(left.input_tokens, right.input_tokens);
    if (inputTokens.kind === "invalid") return inputTokens;
    const outputTokens = addSafeIntegers(
        left.output_tokens,
        right.output_tokens,
    );
    if (outputTokens.kind === "invalid") return outputTokens;
    const unknownUsageRequests = addSafeIntegers(
        unknownUsageRequestsFor(left),
        unknownUsageRequestsFor(right),
    );
    if (unknownUsageRequests.kind === "invalid") return unknownUsageRequests;
    return valid(
        includeUnknownUsageRequests(
            {
                requests: requests.value,
                input_tokens: inputTokens.value,
                output_tokens: outputTokens.value,
            },
            unknownUsageRequests.value,
        ),
    );
};

const totalReviewUsageResult = (usage: ReviewUsageBreakdown) => {
    const evaluation = validateTotals(usage.evaluation);
    if (evaluation.kind === "invalid") return evaluation;
    const integrity = validateTotals(usage.integrity);
    if (integrity.kind === "invalid") return integrity;
    return addUsageTotals(usage.evaluation, usage.integrity);
};

/** The evaluation and integrity totals combined; invalid or unrepresentable totals throw. */
export const totalReviewUsage = (usage: ReviewUsageBreakdown) =>
    atPublicBoundary(totalReviewUsageResult(usage));

/**
 * Adds two breakdowns kind by kind. Every input must be valid, and both each
 * kind's sum and the combined total must stay safe integers; otherwise it throws.
 */
const addReviewUsageBreakdownsResult = (
    left: ReviewUsageBreakdown,
    right: ReviewUsageBreakdown,
) => {
    const totalsToValidate = [
        left.evaluation,
        left.integrity,
        right.evaluation,
        right.integrity,
    ];
    for (const totals of totalsToValidate) {
        const result = validateTotals(totals);
        if (result.kind === "invalid") return result;
    }
    const evaluation = addUsageTotals(left.evaluation, right.evaluation);
    if (evaluation.kind === "invalid") return evaluation;
    const integrity = addUsageTotals(left.integrity, right.integrity);
    if (integrity.kind === "invalid") return integrity;
    const usage = {
        evaluation: evaluation.value,
        integrity: integrity.value,
    };
    // Computing the combined total checks that it is representable too.
    const total = totalReviewUsageResult(usage);
    if (total.kind === "invalid") return total;
    return valid(usage);
};

export const addReviewUsageBreakdowns = (
    left: ReviewUsageBreakdown,
    right: ReviewUsageBreakdown,
) => atPublicBoundary(addReviewUsageBreakdownsResult(left, right));

const kindForObservation = (observation: ReviewUsageObservation) => {
    if (observation.kind !== undefined) {
        if (
            observation.kind !== "evaluation" &&
            observation.kind !== "integrity"
        ) {
            return invalid(
                new Error("Review usage evidence has an invalid kind."),
            );
        }
        return valid(observation.kind);
    }
    return valid(
        EVALUATION_STAGES.has(observation.stage) ? "evaluation" : "integrity",
    );
};

const isUsageStatus = (status: number) =>
    Number.isSafeInteger(status) &&
    (status === 0 || status >= 100) &&
    status <= 599;

const isTokenCount = (count: number) =>
    Number.isSafeInteger(count) && count >= 0;

/** One observation's totals: an HTTP status is one unknown-usage request; tokens are one known request. */
const observedTotals = (observation: ReviewUsageObservation) => {
    if ("status" in observation) {
        if (
            !isUsageStatus(observation.status) ||
            "inputTokens" in observation ||
            "outputTokens" in observation
        ) {
            return invalid(new Error("Review usage evidence is invalid."));
        }
        return valid({
            requests: 0,
            input_tokens: 0,
            output_tokens: 0,
            unknownUsageRequests: 1,
        });
    }
    if (
        !isTokenCount(observation.inputTokens) ||
        !isTokenCount(observation.outputTokens)
    ) {
        return invalid(new Error("Review usage evidence is invalid."));
    }
    return valid({
        requests: 1,
        input_tokens: observation.inputTokens,
        output_tokens: observation.outputTokens,
    });
};

/** One validated observation as a breakdown under its kind; rejected attempts count as integrity. */
const observationBreakdown = (
    observation: ReviewUsageObservation,
    rejected: boolean,
) => {
    if (
        typeof observation.stage !== "string" ||
        observation.stage.trim().length === 0
    ) {
        return invalid(new Error("Review usage evidence is invalid."));
    }
    const observedKind = kindForObservation(observation);
    if (observedKind.kind === "invalid") return observedKind;
    const totals = observedTotals(observation);
    if (totals.kind === "invalid") return totals;
    return valid(
        (rejected ? "integrity" : observedKind.value) === "evaluation"
            ? { evaluation: totals.value, integrity: emptyTotals() }
            : { evaluation: emptyTotals(), integrity: totals.value },
    );
};

const reviewUsageForObservationsResult = (
    observations: readonly ReviewUsageObservation[],
    options: { rejected?: boolean } = {},
) => {
    let usage: ReviewUsageBreakdown = emptyReviewUsageBreakdown();
    for (const observation of observations) {
        const breakdown = observationBreakdown(
            observation,
            options.rejected === true,
        );
        if (breakdown.kind === "invalid") return breakdown;
        const next = addReviewUsageBreakdownsResult(usage, breakdown.value);
        if (next.kind === "invalid") return next;
        usage = next.value;
    }
    return valid(usage);
};

export const reviewUsageForObservations = (
    observations: readonly ReviewUsageObservation[],
    options: { rejected?: boolean } = {},
) => atPublicBoundary(reviewUsageForObservationsResult(observations, options));

const reviewUsageForEvidenceResult = (evidence: {
    usage: readonly ReviewUsageObservation[];
}) => {
    const result = reviewUsageForObservationsResult(evidence.usage);
    if (result.kind === "invalid") return result;
    const usage = result.value;
    if (
        usage.evaluation.requests !== 1 ||
        unknownUsageRequestsFor(usage.evaluation) !== 0
    ) {
        return invalid(
            new Error(
                "Review usage evidence must identify exactly one adopted evaluation response.",
            ),
        );
    }
    return valid(usage);
};

export const reviewUsageForEvidence = (evidence: {
    usage: readonly ReviewUsageObservation[];
}) => atPublicBoundary(reviewUsageForEvidenceResult(evidence));

const totalsMatch = (left: ReviewUsageTotals, right: ReviewUsageTotals) =>
    left.requests === right.requests &&
    left.input_tokens === right.input_tokens &&
    left.output_tokens === right.output_tokens &&
    unknownUsageRequestsFor(left) === unknownUsageRequestsFor(right);

export const sameReviewUsageBreakdown = (
    left: ReviewUsageBreakdown,
    right: ReviewUsageBreakdown,
) =>
    totalsMatch(left.evaluation, right.evaluation) &&
    totalsMatch(left.integrity, right.integrity);

const evaluationUsageMatches = (
    usage: ReviewUsageBreakdown,
    result: ReviewResult["usage"],
) =>
    usage.evaluation.requests > 0 &&
    unknownUsageRequestsFor(usage.evaluation) === 0 &&
    usage.evaluation.input_tokens === result.input_tokens &&
    usage.evaluation.output_tokens === result.output_tokens;

const combinedEvidenceUsage = (
    evidence: readonly NonNullable<ReviewResult["evidence"]>[],
) => {
    let combined: ReviewUsageBreakdown = emptyReviewUsageBreakdown();
    for (const item of evidence) {
        const validated = reviewUsageForEvidenceResult(item);
        if (validated.kind === "invalid") return validated;
        const next = addReviewUsageBreakdownsResult(combined, validated.value);
        if (next.kind === "invalid") return next;
        combined = next.value;
    }
    return valid(combined);
};

/** The usage a result adopts: its request evidence, else its breakdown, else its reported usage. */
const adoptedUsageFor = (result: ReviewResult) => {
    const requestEvidence = result.requestEvidence?.map(
        ({ evidence }) => evidence,
    );
    const evidence = requestEvidence?.length
        ? requestEvidence
        : result.evidence === undefined
          ? []
          : [result.evidence];
    if (evidence.length > 0) return combinedEvidenceUsage(evidence);
    const usage = result.usageBreakdown ?? {
        evaluation: {
            requests: 1,
            input_tokens: result.usage.input_tokens,
            output_tokens: result.usage.output_tokens,
        },
        integrity: emptyTotals(),
    };
    const totals = totalReviewUsageResult(usage);
    if (totals.kind === "invalid") return totals;
    return valid(usage);
};

const reviewUsageForResultResult = (result: ReviewResult) => {
    const usage = adoptedUsageFor(result);
    if (usage.kind === "invalid") return usage;
    if (!evaluationUsageMatches(usage.value, result.usage)) {
        return invalid(
            new Error(
                "Review usage evidence does not match the adopted evaluation usage.",
            ),
        );
    }
    if (
        result.usageBreakdown !== undefined &&
        !sameReviewUsageBreakdown(usage.value, result.usageBreakdown)
    ) {
        return invalid(
            new Error(
                "Review usage breakdown does not match its provider evidence.",
            ),
        );
    }
    return usage;
};

export const reviewUsageForResult = (result: ReviewResult) =>
    atPublicBoundary(reviewUsageForResultResult(result));
