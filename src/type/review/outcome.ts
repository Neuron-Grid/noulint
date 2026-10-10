import type { createMeceFailureReport } from "@/src/review/mece.ts";
import type { SystemOneUsageAttempt } from "@/src/type/review/system-one.ts";

export type ReviewStatus = "PASS" | "UNCERTAIN" | "WARN" | "BLOCK";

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
