import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

/** An attempt's usage: counts in one unit, or explicitly unknown. */
type AttemptUsage =
    | { kind: "known"; unit: string; input: number; output: number }
    | { kind: "unknown" };

type KnownUsage = Extract<AttemptUsage, { kind: "known" }>;

type UnitTotal = { input: number; output: number };

const invalid = (message: string) => ({ kind: "invalid", message }) as const;

const UNKNOWN_USAGE: AttemptUsage = { kind: "unknown" };

/** One validated attempt with its retry flag and usage. */
type CheckedAttempt = {
    attempt: SystemOneUsageAttempt;
    isRetry: boolean;
    usage: AttemptUsage;
};

/** Validates numbering, retry marker, phase, and outcome; returns whether the attempt is a retry. */
const checkAttemptRecord = (attempt: SystemOneUsageAttempt) => {
    if (!Number.isSafeInteger(attempt.attempt) || attempt.attempt < 1) {
        return invalid(
            "System One usage attempt numbers must be positive safe integers.",
        );
    }
    const isRetry = attempt.attempt > 1;
    if (attempt.retry !== isRetry)
        return invalid(
            "System One retry marker does not match its attempt number.",
        );
    if (attempt.phase !== "evaluation" && attempt.phase !== "conformance")
        return invalid("System One usage phase is invalid.");
    if (attempt.phase === "conformance" && isRetry)
        return invalid("System One conformance attempts cannot be retried.");
    if (
        attempt.outcome !== "failed" &&
        attempt.outcome !== "unknown" &&
        attempt.outcome !== "succeeded"
    )
        return invalid("System One usage outcome is invalid.");
    return { kind: "valid", value: isRetry } as const;
};

/** The attempt's validated usage counts, or unknown when it reports no counts in the unknown unit. */
const usageOf = ({ usage }: SystemOneUsageAttempt) => {
    if (usage.unit === "unknown" && !("input" in usage) && !("output" in usage))
        return { kind: "valid", value: UNKNOWN_USAGE } as const;
    if (!("input" in usage) || !("output" in usage))
        return invalid("System One usage entry is incomplete.");
    const countsAreValid =
        typeof usage.unit === "string" &&
        usage.unit.trim().length > 0 &&
        Number.isFinite(usage.input) &&
        usage.input >= 0 &&
        Number.isFinite(usage.output) &&
        usage.output >= 0;
    if (!countsAreValid)
        return invalid(
            "System One usage counts must be finite and nonnegative.",
        );
    return {
        kind: "valid",
        value: {
            kind: "known",
            unit: usage.unit,
            input: usage.input,
            output: usage.output,
        },
    } as const;
};

const checkAttempt = (attempt: SystemOneUsageAttempt) => {
    const record = checkAttemptRecord(attempt);
    if (record.kind === "invalid") return record;
    const usage = usageOf(attempt);
    if (usage.kind === "invalid") return usage;
    return {
        kind: "valid",
        value: { attempt, isRetry: record.value, usage: usage.value },
    } as const;
};

const isSafeSum = (value: number) =>
    Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value));

/** A unit's running total after one more attempt. */
const addedTotal = (previous: UnitTotal | undefined, usage: KnownUsage) => {
    const next = {
        input: (previous?.input ?? 0) + usage.input,
        output: (previous?.output ?? 0) + usage.output,
    };
    if (!isSafeSum(next.input) || !isSafeSum(next.output))
        return invalid(
            "System One usage total overflowed its safe numeric range.",
        );
    return { kind: "valid", value: next } as const;
};

/** Sums known usage per unit in attempt order; units keep their first-seen order. */
const totalsByUnitOf = (attempts: readonly CheckedAttempt[]) => {
    const totals = new Map<string, UnitTotal>();
    for (const { usage } of attempts) {
        if (usage.kind === "unknown") continue;
        const total = addedTotal(totals.get(usage.unit), usage);
        if (total.kind === "invalid") return total;
        totals.set(usage.unit, total.value);
    }
    return { kind: "valid", value: Object.fromEntries(totals) } as const;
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
    unknownUsageAttempts: checked.filter(
        ({ usage }) => usage.kind === "unknown",
    ).length,
});

/** Sums known usage overall, by phase, and separately for retries and failures. */
const usageTotals = (checked: readonly CheckedAttempt[]) => {
    const totalsByUnit = totalsByUnitOf(checked);
    if (totalsByUnit.kind === "invalid") return totalsByUnit;
    const evaluation = totalsByUnitOf(checked.filter(isPhase("evaluation")));
    if (evaluation.kind === "invalid") return evaluation;
    const conformance = totalsByUnitOf(checked.filter(isPhase("conformance")));
    if (conformance.kind === "invalid") return conformance;
    const retries = totalsByUnitOf(checked.filter(isRetryAttempt));
    if (retries.kind === "invalid") return retries;
    const failures = totalsByUnitOf(checked.filter(hasOutcome("failed")));
    if (failures.kind === "invalid") return failures;
    return {
        kind: "valid",
        value: {
            totalsByUnit: totalsByUnit.value,
            totalsByPhase: {
                evaluation: evaluation.value,
                conformance: conformance.value,
            },
            retryUsageByUnit: retries.value,
            failedUsageByUnit: failures.value,
        },
    } as const;
};

/** Validates and summarizes attempts by phase and unit, preserving retry and failure usage separately.
 * @param attempts Provider-reported evaluation and conformance attempts.
 */
export const checkSystemOneUsage = (
    attempts: readonly SystemOneUsageAttempt[],
) => {
    const checked: CheckedAttempt[] = [];
    for (const attempt of attempts) {
        const result = checkAttempt(attempt);
        if (result.kind === "invalid") return result;
        checked.push(result.value);
    }
    const totals = usageTotals(checked);
    if (totals.kind === "invalid") return totals;
    return {
        kind: "valid",
        value: { ...attemptCounts(checked), ...totals.value },
    } as const;
};

/** Summarizes attempts by phase and unit while preserving retry and failure usage separately.
 * @param attempts Provider-reported evaluation and conformance attempts.
 */
export const summarizeSystemOneUsage = (
    attempts: readonly SystemOneUsageAttempt[],
) => {
    const result = checkSystemOneUsage(attempts);
    if (result.kind === "invalid") throw new Error(result.message);
    return result.value;
};
