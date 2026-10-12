import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

const addUsageTotals = (
    totals: Map<string, { input: number; output: number }>,
    unit: string,
    input: number,
    output: number,
) => {
    const countsAreValid =
        typeof unit === "string" &&
        unit.trim().length > 0 &&
        Number.isFinite(input) &&
        input >= 0 &&
        Number.isFinite(output) &&
        output >= 0;
    if (!countsAreValid)
        throw new Error(
            "System One usage counts must be finite and nonnegative.",
        );
    const previous = totals.get(unit) ?? { input: 0, output: 0 };
    const inputTotal = previous.input + input;
    const outputTotal = previous.output + output;
    const sumsAreValid =
        Number.isFinite(inputTotal) &&
        Number.isFinite(outputTotal) &&
        (!Number.isInteger(inputTotal) || Number.isSafeInteger(inputTotal)) &&
        (!Number.isInteger(outputTotal) || Number.isSafeInteger(outputTotal));
    if (!sumsAreValid)
        throw new Error(
            "System One usage total overflowed its safe numeric range.",
        );
    totals.set(unit, { input: inputTotal, output: outputTotal });
};

const usageTotalsObject = (
    totals: Map<string, { input: number; output: number }>,
) => Object.fromEntries(totals);

/** Summarizes attempts by phase and unit while preserving retry and failure usage separately.
 * @param attempts Provider-reported evaluation and conformance attempts.
 */
export const summarizeSystemOneUsage = (
    attempts: readonly SystemOneUsageAttempt[],
) => {
    let evaluationAttempts = 0;
    let conformanceAttempts = 0;
    let retryAttempts = 0;
    let failedAttempts = 0;
    let unknownAttempts = 0;
    let unknownUsageAttempts = 0;
    const totalsByUnit = new Map<string, { input: number; output: number }>();
    const evaluationTotalsByUnit = new Map<
        string,
        { input: number; output: number }
    >();
    const conformanceTotalsByUnit = new Map<
        string,
        { input: number; output: number }
    >();
    const retryUsageByUnit = new Map<
        string,
        { input: number; output: number }
    >();
    const failedUsageByUnit = new Map<
        string,
        { input: number; output: number }
    >();

    for (const attempt of attempts) {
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
        switch (attempt.phase) {
            case "evaluation":
                evaluationAttempts += 1;
                break;
            case "conformance":
                if (isRetry)
                    throw new Error(
                        "System One conformance attempts cannot be retried.",
                    );
                conformanceAttempts += 1;
                break;
            default:
                throw new Error("System One usage phase is invalid.");
        }
        if (isRetry) retryAttempts += 1;
        if (attempt.outcome === "failed") failedAttempts += 1;
        else if (attempt.outcome === "unknown") unknownAttempts += 1;
        else if (attempt.outcome !== "succeeded")
            throw new Error("System One usage outcome is invalid.");

        if (
            attempt.usage.unit === "unknown" &&
            !("input" in attempt.usage) &&
            !("output" in attempt.usage)
        ) {
            unknownUsageAttempts += 1;
            continue;
        }
        if (!("input" in attempt.usage) || !("output" in attempt.usage)) {
            throw new Error("System One usage entry is incomplete.");
        }
        const unit = attempt.usage.unit;
        addUsageTotals(
            totalsByUnit,
            unit,
            attempt.usage.input,
            attempt.usage.output,
        );
        const phaseTotals =
            attempt.phase === "evaluation"
                ? evaluationTotalsByUnit
                : conformanceTotalsByUnit;
        addUsageTotals(
            phaseTotals,
            unit,
            attempt.usage.input,
            attempt.usage.output,
        );
        if (isRetry)
            addUsageTotals(
                retryUsageByUnit,
                unit,
                attempt.usage.input,
                attempt.usage.output,
            );
        if (attempt.outcome === "failed")
            addUsageTotals(
                failedUsageByUnit,
                unit,
                attempt.usage.input,
                attempt.usage.output,
            );
    }

    return {
        evaluationAttempts,
        conformanceAttempts,
        retryAttempts,
        failedAttempts,
        unknownAttempts,
        unknownUsageAttempts,
        totalsByUnit: usageTotalsObject(totalsByUnit),
        totalsByPhase: {
            evaluation: usageTotalsObject(evaluationTotalsByUnit),
            conformance: usageTotalsObject(conformanceTotalsByUnit),
        },
        retryUsageByUnit: usageTotalsObject(retryUsageByUnit),
        failedUsageByUnit: usageTotalsObject(failedUsageByUnit),
    };
};
