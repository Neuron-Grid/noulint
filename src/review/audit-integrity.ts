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
