import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

/** An attempt's usage: counts in one unit, or explicitly unknown. */
type AttemptUsage =
    | { kind: "known"; unit: string; input: number; output: number }
    | { kind: "unknown" };

type KnownUsage = Extract<AttemptUsage, { kind: "known" }>;

type UnitTotal = { input: number; output: number };

const UNKNOWN_USAGE: AttemptUsage = { kind: "unknown" };

/** One validated attempt with its retry flag and usage. */
type CheckedAttempt = {
    attempt: SystemOneUsageAttempt;
    isRetry: boolean;
    usage: AttemptUsage;
};

/** Validates numbering, retry marker, phase, and outcome; returns whether the attempt is a retry. */
const assertAttemptRecord = (attempt: SystemOneUsageAttempt) => {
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
    return isRetry;
};

/** The attempt's validated usage counts, or unknown when it reports no counts in the unknown unit. */
const usageOf = ({ usage }: SystemOneUsageAttempt): AttemptUsage => {
    if (usage.unit === "unknown" && !("input" in usage) && !("output" in usage))
        return UNKNOWN_USAGE;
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
        kind: "known",
        unit: usage.unit,
        input: usage.input,
        output: usage.output,
    };
};

const checkAttempt = (attempt: SystemOneUsageAttempt): CheckedAttempt => ({
    attempt,
    isRetry: assertAttemptRecord(attempt),
    usage: usageOf(attempt),
});

const isSafeSum = (value: number) =>
    Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value));

/** A unit's running total after one more attempt; a sum outside the safe numeric range throws. */
const addedTotal = (
    previous: UnitTotal | undefined,
    usage: KnownUsage,
): UnitTotal => {
    const next = {
        input: (previous?.input ?? 0) + usage.input,
        output: (previous?.output ?? 0) + usage.output,
    };
    if (!isSafeSum(next.input) || !isSafeSum(next.output))
        throw new Error(
            "System One usage total overflowed its safe numeric range.",
        );
    return next;
};

/** Sums known usage per unit in attempt order; units keep their first-seen order. */
const totalsByUnitOf = (attempts: readonly CheckedAttempt[]) =>
    Object.fromEntries(
        attempts.reduce<ReadonlyMap<string, UnitTotal>>(
            (totals, { usage }) =>
                usage.kind === "unknown"
                    ? totals
                    : new Map(totals).set(
                          usage.unit,
                          addedTotal(totals.get(usage.unit), usage),
                      ),
            new Map(),
        ),
    );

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
    unknownUsageAttempts: checked.filter(
        ({ usage }) => usage.kind === "unknown",
    ).length,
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
