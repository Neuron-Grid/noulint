import type {
    ReviewResult,
    ReviewUsageBreakdown,
    ReviewUsageObservation,
    ReviewUsageTotals,
} from "@/src/type/review/response.ts";

const EVALUATION_STAGES: ReadonlySet<string> = new Set([
    "actual-1",
    "actual",
    "review",
]);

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
        throw new RangeError(
            "Review usage totals exceed the safe integer range.",
        );
    }
    return sum;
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
        throw new Error(
            "Review usage values must be non-negative safe integers.",
        );
    }
};

/** Adds two validated totals of one usage kind; any sum outside the safe range throws. */
const addUsageTotals = (
    left: ReviewUsageTotals,
    right: ReviewUsageTotals,
): ReviewUsageTotals =>
    includeUnknownUsageRequests(
        {
            requests: addSafeIntegers(left.requests, right.requests),
            input_tokens: addSafeIntegers(
                left.input_tokens,
                right.input_tokens,
            ),
            output_tokens: addSafeIntegers(
                left.output_tokens,
                right.output_tokens,
            ),
        },
        addSafeIntegers(
            unknownUsageRequestsFor(left),
            unknownUsageRequestsFor(right),
        ),
    );

/** The evaluation and integrity totals combined; invalid or unrepresentable totals throw. */
export const totalReviewUsage = (usage: ReviewUsageBreakdown) => {
    validateTotals(usage.evaluation);
    validateTotals(usage.integrity);
    return addUsageTotals(usage.evaluation, usage.integrity);
};

/**
 * Adds two breakdowns kind by kind. Every input must be valid, and both each
 * kind's sum and the combined total must stay safe integers; otherwise it throws.
 */
export const addReviewUsageBreakdowns = (
    left: ReviewUsageBreakdown,
    right: ReviewUsageBreakdown,
) => {
    [
        left.evaluation,
        left.integrity,
        right.evaluation,
        right.integrity,
    ].forEach(validateTotals);
    const usage = {
        evaluation: addUsageTotals(left.evaluation, right.evaluation),
        integrity: addUsageTotals(left.integrity, right.integrity),
    };
    // Computing the combined total checks that it is representable too.
    totalReviewUsage(usage);
    return usage;
};

const kindForObservation = (observation: ReviewUsageObservation) => {
    if (observation.kind !== undefined) {
        if (
            observation.kind !== "evaluation" &&
            observation.kind !== "integrity"
        ) {
            throw new Error("Review usage evidence has an invalid kind.");
        }
        return observation.kind;
    }
    return EVALUATION_STAGES.has(observation.stage)
        ? "evaluation"
        : "integrity";
};

const isUsageStatus = (status: number) =>
    Number.isSafeInteger(status) &&
    (status === 0 || status >= 100) &&
    status <= 599;

const isTokenCount = (count: number) =>
    Number.isSafeInteger(count) && count >= 0;

/** One observation's totals: an HTTP status is one unknown-usage request; tokens are one known request. */
const observedTotals = (
    observation: ReviewUsageObservation,
): ReviewUsageTotals => {
    if ("status" in observation) {
        if (
            !isUsageStatus(observation.status) ||
            "inputTokens" in observation ||
            "outputTokens" in observation
        ) {
            throw new Error("Review usage evidence is invalid.");
        }
        return {
            requests: 0,
            input_tokens: 0,
            output_tokens: 0,
            unknownUsageRequests: 1,
        };
    }
    if (
        !isTokenCount(observation.inputTokens) ||
        !isTokenCount(observation.outputTokens)
    ) {
        throw new Error("Review usage evidence is invalid.");
    }
    return {
        requests: 1,
        input_tokens: observation.inputTokens,
        output_tokens: observation.outputTokens,
    };
};

/** One validated observation as a breakdown under its kind; rejected attempts count as integrity. */
const observationBreakdown = (
    observation: ReviewUsageObservation,
    rejected: boolean,
): ReviewUsageBreakdown => {
    if (
        typeof observation.stage !== "string" ||
        observation.stage.trim().length === 0
    ) {
        throw new Error("Review usage evidence is invalid.");
    }
    const observedKind = kindForObservation(observation);
    const totals = observedTotals(observation);
    return (rejected ? "integrity" : observedKind) === "evaluation"
        ? { evaluation: totals, integrity: emptyTotals() }
        : { evaluation: emptyTotals(), integrity: totals };
};

export const reviewUsageForObservations = (
    observations: readonly ReviewUsageObservation[],
    options: { rejected?: boolean } = {},
) =>
    observations.reduce<ReviewUsageBreakdown>(
        (usage, observation) =>
            addReviewUsageBreakdowns(
                usage,
                observationBreakdown(observation, options.rejected === true),
            ),
        emptyReviewUsageBreakdown(),
    );

export const reviewUsageForEvidence = (evidence: {
    usage: readonly ReviewUsageObservation[];
}) => {
    const usage = reviewUsageForObservations(evidence.usage);
    if (
        usage.evaluation.requests !== 1 ||
        unknownUsageRequestsFor(usage.evaluation) !== 0
    ) {
        throw new Error(
            "Review usage evidence must identify exactly one adopted evaluation response.",
        );
    }
    return usage;
};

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

/** The usage a result adopts: its request evidence, else its breakdown, else its reported usage. */
const adoptedUsageFor = (result: ReviewResult): ReviewUsageBreakdown => {
    const requestEvidence = result.requestEvidence?.map(
        ({ evidence }) => evidence,
    );
    const evidence = requestEvidence?.length
        ? requestEvidence
        : result.evidence === undefined
          ? []
          : [result.evidence];
    if (evidence.length > 0)
        return evidence.reduce(
            (combined, item) =>
                addReviewUsageBreakdowns(
                    combined,
                    reviewUsageForEvidence(item),
                ),
            emptyReviewUsageBreakdown(),
        );
    const usage = result.usageBreakdown ?? {
        evaluation: {
            requests: 1,
            input_tokens: result.usage.input_tokens,
            output_tokens: result.usage.output_tokens,
        },
        integrity: emptyTotals(),
    };
    totalReviewUsage(usage);
    return usage;
};

export const reviewUsageForResult = (result: ReviewResult) => {
    const usage = adoptedUsageFor(result);
    if (!evaluationUsageMatches(usage, result.usage)) {
        throw new Error(
            "Review usage evidence does not match the adopted evaluation usage.",
        );
    }
    if (
        result.usageBreakdown !== undefined &&
        !sameReviewUsageBreakdown(usage, result.usageBreakdown)
    ) {
        throw new Error(
            "Review usage breakdown does not match its provider evidence.",
        );
    }
    return usage;
};
