import type {
    ReviewResult,
    ReviewUsageBreakdown,
    ReviewUsageObservation,
    ReviewUsageTotals,
} from "@/src/type/review/response.ts";

const EVALUATION_STAGES = new Set(["actual-1", "actual", "review"]);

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
    const values = [totals.requests, totals.input_tokens, totals.output_tokens];
    if (totals.unknownUsageRequests !== undefined) {
        values.push(totals.unknownUsageRequests);
    }
    for (const value of values) {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new Error(
                "Review usage values must be non-negative safe integers.",
            );
        }
    }
};

export const totalReviewUsage = (usage: ReviewUsageBreakdown) => {
    validateTotals(usage.evaluation);
    validateTotals(usage.integrity);
    const unknownUsageRequests = addSafeIntegers(
        unknownUsageRequestsFor(usage.evaluation),
        unknownUsageRequestsFor(usage.integrity),
    );
    return includeUnknownUsageRequests(
        {
            requests: addSafeIntegers(
                usage.evaluation.requests,
                usage.integrity.requests,
            ),
            input_tokens: addSafeIntegers(
                usage.evaluation.input_tokens,
                usage.integrity.input_tokens,
            ),
            output_tokens: addSafeIntegers(
                usage.evaluation.output_tokens,
                usage.integrity.output_tokens,
            ),
        },
        unknownUsageRequests,
    );
};

export const addReviewUsageBreakdowns = (
    left: ReviewUsageBreakdown,
    right: ReviewUsageBreakdown,
) => {
    validateTotals(left.evaluation);
    validateTotals(left.integrity);
    validateTotals(right.evaluation);
    validateTotals(right.integrity);
    const evaluationUnknownUsageRequests = addSafeIntegers(
        unknownUsageRequestsFor(left.evaluation),
        unknownUsageRequestsFor(right.evaluation),
    );
    const integrityUnknownUsageRequests = addSafeIntegers(
        unknownUsageRequestsFor(left.integrity),
        unknownUsageRequestsFor(right.integrity),
    );
    const usage = {
        evaluation: includeUnknownUsageRequests(
            {
                requests: addSafeIntegers(
                    left.evaluation.requests,
                    right.evaluation.requests,
                ),
                input_tokens: addSafeIntegers(
                    left.evaluation.input_tokens,
                    right.evaluation.input_tokens,
                ),
                output_tokens: addSafeIntegers(
                    left.evaluation.output_tokens,
                    right.evaluation.output_tokens,
                ),
            },
            evaluationUnknownUsageRequests,
        ),
        integrity: includeUnknownUsageRequests(
            {
                requests: addSafeIntegers(
                    left.integrity.requests,
                    right.integrity.requests,
                ),
                input_tokens: addSafeIntegers(
                    left.integrity.input_tokens,
                    right.integrity.input_tokens,
                ),
                output_tokens: addSafeIntegers(
                    left.integrity.output_tokens,
                    right.integrity.output_tokens,
                ),
            },
            integrityUnknownUsageRequests,
        ),
    };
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

export const reviewUsageForObservations = (
    observations: readonly ReviewUsageObservation[],
    options: { rejected?: boolean } = {},
) => {
    let usage: ReviewUsageBreakdown = emptyReviewUsageBreakdown();
    for (const observation of observations) {
        if (
            typeof observation.stage !== "string" ||
            observation.stage.trim().length === 0
        ) {
            throw new Error("Review usage evidence is invalid.");
        }
        const observedKind = kindForObservation(observation);
        const kind = options.rejected ? "integrity" : observedKind;
        const counts: ReviewUsageBreakdown = emptyReviewUsageBreakdown();
        if ("status" in observation) {
            if (
                !Number.isSafeInteger(observation.status) ||
                (observation.status !== 0 && observation.status < 100) ||
                observation.status > 599 ||
                "inputTokens" in observation ||
                "outputTokens" in observation
            ) {
                throw new Error("Review usage evidence is invalid.");
            }
            counts[kind] = {
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                unknownUsageRequests: 1,
            };
        } else {
            if (
                !Number.isSafeInteger(observation.inputTokens) ||
                observation.inputTokens < 0 ||
                !Number.isSafeInteger(observation.outputTokens) ||
                observation.outputTokens < 0
            ) {
                throw new Error("Review usage evidence is invalid.");
            }
            counts[kind] = {
                requests: 1,
                input_tokens: observation.inputTokens,
                output_tokens: observation.outputTokens,
            };
        }
        usage = addReviewUsageBreakdowns(usage, counts);
    }
    return usage;
};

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

export const reviewUsageForResult = (result: ReviewResult) => {
    const requestEvidence = result.requestEvidence?.map(
        ({ evidence }) => evidence,
    );
    const evidence = requestEvidence?.length
        ? requestEvidence
        : result.evidence === undefined
          ? []
          : [result.evidence];

    let usage: ReviewUsageBreakdown;
    if (evidence.length > 0) {
        usage = evidence.reduce(
            (combined, item) =>
                addReviewUsageBreakdowns(
                    combined,
                    reviewUsageForEvidence(item),
                ),
            emptyReviewUsageBreakdown(),
        );
    } else if (result.usageBreakdown !== undefined) {
        usage = result.usageBreakdown;
        totalReviewUsage(usage);
    } else {
        usage = {
            evaluation: {
                requests: 1,
                input_tokens: result.usage.input_tokens,
                output_tokens: result.usage.output_tokens,
            },
            integrity: emptyTotals(),
        };
        totalReviewUsage(usage);
    }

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
