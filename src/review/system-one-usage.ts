import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

type KnownUsage = { unit: string; input: number; output: number };

/** One validated attempt and its known usage, or `undefined` for explicitly unknown usage. */
type CheckedAttempt = {
    attempt: SystemOneUsageAttempt;
    isRetry: boolean;
    usage: KnownUsage | undefined;
};

/** Validates numbering, retry marker, phase, outcome, and usage shape and counts of one attempt. */
const checkAttempt = (attempt: SystemOneUsageAttempt): CheckedAttempt => {
    if (!Number.isSafeInteger(attempt.attempt) || attempt.attempt < 1) {
        throw new Error(
            "System One usage attempt numbers must be positive safe integers.",
        );
    }
    const isRetry = attempt.attempt > 1;
    if (attempt.retry !== isRetry)
        throw new Error(
            "System One retry marker does not match its attempt number.",
        );
    if (attempt.phase !== "evaluation" && attempt.phase !== "conformance")
        throw new Error("System One usage phase is invalid.");
    if (attempt.phase === "conformance" && isRetry)
        throw new Error("System One conformance attempts cannot be retried.");
    if (
        attempt.outcome !== "failed" &&
        attempt.outcome !== "unknown" &&
        attempt.outcome !== "succeeded"
    )
        throw new Error("System One usage outcome is invalid.");

    const { usage } = attempt;
    if (usage.unit === "unknown" && !("input" in usage) && !("output" in usage))
        return { attempt, isRetry, usage: undefined };
    if (!("input" in usage) || !("output" in usage))
        throw new Error("System One usage entry is incomplete.");
    const countsAreValid =
        typeof usage.unit === "string" &&
        usage.unit.trim().length > 0 &&
        Number.isFinite(usage.input) &&
        usage.input >= 0 &&
        Number.isFinite(usage.output) &&
        usage.output >= 0;
    if (!countsAreValid)
        throw new Error(
            "System One usage counts must be finite and nonnegative.",
        );
    return {
        attempt,
        isRetry,
        usage: { unit: usage.unit, input: usage.input, output: usage.output },
    };
};

const isSafeSum = (value: number) =>
    Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value));

/** Sums usage per unit in attempt order; a sum outside the safe numeric range throws. */
const totalsByUnitOf = (attempts: readonly CheckedAttempt[]) => {
    const totals = new Map<string, { input: number; output: number }>();
    for (const { usage } of attempts) {
        if (usage === undefined) continue;
        const previous = totals.get(usage.unit) ?? { input: 0, output: 0 };
        const next = {
            input: previous.input + usage.input,
            output: previous.output + usage.output,
        };
        if (!isSafeSum(next.input) || !isSafeSum(next.output))
            throw new Error(
                "System One usage total overflowed its safe numeric range.",
            );
        totals.set(usage.unit, next);
    }
    return Object.fromEntries(totals);
};

const isPhase =
    (phase: SystemOneUsageAttempt["phase"]) =>
    ({ attempt }: CheckedAttempt) =>
        attempt.phase === phase;

const hasOutcome =
    (outcome: SystemOneUsageAttempt["outcome"]) =>
    ({ attempt }: CheckedAttempt) =>
        attempt.outcome === outcome;

const isRetryAttempt = ({ isRetry }: CheckedAttempt) => isRetry;

/** Counts attempts by phase, retry, outcome, and unknown usage. */
const attemptCounts = (checked: readonly CheckedAttempt[]) => ({
    evaluationAttempts: checked.filter(isPhase("evaluation")).length,
    conformanceAttempts: checked.filter(isPhase("conformance")).length,
    retryAttempts: checked.filter(isRetryAttempt).length,
    failedAttempts: checked.filter(hasOutcome("failed")).length,
    unknownAttempts: checked.filter(hasOutcome("unknown")).length,
    unknownUsageAttempts: checked.filter(({ usage }) => usage === undefined)
        .length,
});

/** Sums known usage overall, by phase, and separately for retries and failures. */
const usageTotals = (checked: readonly CheckedAttempt[]) => ({
    totalsByUnit: totalsByUnitOf(checked),
    totalsByPhase: {
        evaluation: totalsByUnitOf(checked.filter(isPhase("evaluation"))),
        conformance: totalsByUnitOf(checked.filter(isPhase("conformance"))),
    },
    retryUsageByUnit: totalsByUnitOf(checked.filter(isRetryAttempt)),
    failedUsageByUnit: totalsByUnitOf(checked.filter(hasOutcome("failed"))),
});

/** Summarizes attempts by phase and unit while preserving retry and failure usage separately.
 * @param attempts Provider-reported evaluation and conformance attempts.
 */
export const summarizeSystemOneUsage = (
    attempts: readonly SystemOneUsageAttempt[],
) => {
    const checked = attempts.map(checkAttempt);
    return { ...attemptCounts(checked), ...usageTotals(checked) };
};
