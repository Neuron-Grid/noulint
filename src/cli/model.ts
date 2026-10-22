import type { ReviewDetailLimit, ReviewSourceName } from "@/src/audit/input.ts";

type CliAction = "help" | "review" | "version";

export type CliOptions = {
    action: CliAction;
    cwd: string;
    source: ReviewSourceName;
    details?: ReviewDetailLimit;
    certificatePath?: string;
    experimentalOptIn?: boolean;
};

export type CliParseResult =
    | { ok: true; options: CliOptions }
    | { ok: false; message: string };
