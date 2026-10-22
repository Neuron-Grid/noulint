import type { AuditEvaluation } from "@/src/audit/mece/evaluation-evidence.ts";
import type { MecePlan } from "@/src/audit/mece/plan.ts";
import { certifyAuditResult } from "@/src/audit/result.ts";
import type { SystemOneUsageAttempt } from "@/src/audit/system-one/model.ts";
import { MeceExecutionError } from "@/src/engine/errors.ts";

/** Converts an incomplete audit to the public catchable execution error, retaining every attempt. */
export const completeAuditResult = (
    plan: MecePlan,
    execution: {
        evaluations: readonly AuditEvaluation[];
        attempts: readonly SystemOneUsageAttempt[];
    },
) => {
    const completion = certifyAuditResult(plan, execution);
    if (completion.status === "incomplete")
        throw new MeceExecutionError(
            completion.report,
            execution.attempts,
            completion.reasons,
        );
    return completion.result;
};
