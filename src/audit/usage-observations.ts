import type { SystemOneUsageAttempt } from "@/src/audit/system-one/model.ts";
import type { ReviewUsageObservation } from "@/src/audit/usage-model.ts";

// The old text report retains adopted token totals. The certificate ledger is
// authoritative for phase/unit/retry/failure accounting, including unknown usage.
export const reportUsage = (attempts: readonly SystemOneUsageAttempt[]) =>
    attempts.map((attempt, index) => {
        const base = {
            stage: `attempt-${index + 1}`,
            kind:
                attempt.phase === "evaluation" &&
                attempt.outcome === "succeeded"
                    ? ("evaluation" as const)
                    : ("integrity" as const),
        };
        return "input" in attempt.usage && attempt.usage.unit === "tokens"
            ? {
                  ...base,
                  inputTokens: attempt.usage.input,
                  outputTokens: attempt.usage.output,
              }
            : { ...base, status: attempt.httpStatus };
    }) satisfies ReviewUsageObservation[];
