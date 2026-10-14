type AuditFailurePhase =
    | "snapshot"
    | "rule-manifest"
    | "ranges"
    | "request-scope"
    | "evaluation"
    | "aggregation"
    | "request-evidence";

export class AuditIntegrityError extends Error {
    readonly phase: AuditFailurePhase;

    constructor(phase: AuditFailurePhase, reason: string) {
        super(`Audit ${phase} failed: ${reason}`);
        this.name = "AuditIntegrityError";
        this.phase = phase;
    }
}

export const fail = (phase: AuditFailurePhase, reason: string): never => {
    throw new AuditIntegrityError(phase, reason);
};

/** An audit check's outcome: passed, or the phase and reason it failed. */
export type AuditCheck =
    | { ok: true }
    | { ok: false; phase: AuditFailurePhase; reason: string };

export const PASSED: AuditCheck = Object.freeze({ ok: true });

export const failedCheck = (phase: AuditFailurePhase, reason: string) => ({
    ok: false as const,
    phase,
    reason,
});

/** The first failed check in order; later checks are not run. */
export const firstFailedCheck = (
    checks: readonly (() => AuditCheck)[],
): AuditCheck => {
    for (const check of checks) {
        const result = check();
        if (!result.ok) return result;
    }
    return PASSED;
};

/** Throws a failed check as an `AuditIntegrityError`. */
export const assertCheck: (check: AuditCheck) => asserts check is { ok: true } =
    (check) => {
        if (!check.ok) fail(check.phase, check.reason);
    };
