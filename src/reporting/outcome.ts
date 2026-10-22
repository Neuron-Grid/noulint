import type { createMeceFailureReport } from "@/src/audit/mece.ts";
import type { SystemOneUsageAttempt } from "@/src/audit/system-one/model.ts";

export type ReviewOutcome =
    | { status: "PASS"; exitCode: 0 }
    | { status: "BLOCK"; exitCode: 1 }
    | {
          status: "ERROR";
          exitCode: 2;
          message: string;
          auditFailure?: ReturnType<typeof createMeceFailureReport>;
          usageAttempts?: readonly SystemOneUsageAttempt[];
      };
