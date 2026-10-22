import type { createMeceFailureReport } from "@/src/audit/mece/failure-report.ts";
import { ProviderUsageError } from "@/src/audit/provider-errors.ts";
import { cloneAndFreezeSystemOneValue } from "@/src/audit/system-one/foundation.ts";
import type { SystemOneUsageAttempt } from "@/src/audit/system-one/model.ts";
import { reportUsage } from "@/src/audit/usage-observations.ts";

/** A post-provider failure retains the attempt ledger even when totals cannot be represented. */
export class MeceFinalizationError extends ProviderUsageError {
    readonly attempts: readonly SystemOneUsageAttempt[];

    constructor(attempts: readonly SystemOneUsageAttempt[]) {
        super(
            "Audit finalization failed; no complete certificate was produced.",
            reportUsage(attempts),
        );
        this.name = "MeceFinalizationError";
        this.attempts = cloneAndFreezeSystemOneValue([...attempts]);
        Object.defineProperty(this, "attempts", {
            writable: false,
            configurable: false,
        });
    }
}

/** A failed audit carries terminal obligation states, never a successful certificate. */
export class MeceExecutionError extends ProviderUsageError {
    readonly report: ReturnType<typeof createMeceFailureReport>;
    readonly attempts: readonly SystemOneUsageAttempt[];

    constructor(
        report: ReturnType<typeof createMeceFailureReport>,
        usage: readonly SystemOneUsageAttempt[],
        reasons: readonly string[],
    ) {
        super(
            `Audit incomplete: ${report.failureCount} obligation(s) in ERROR. ${[...new Set(reasons)].join("; ")}`,
            reportUsage(usage),
        );
        this.name = "MeceExecutionError";
        this.report = report;
        this.attempts = cloneAndFreezeSystemOneValue([...usage]);
        Object.defineProperties(this, {
            report: { writable: false, configurable: false },
            attempts: { writable: false, configurable: false },
        });
    }
}
