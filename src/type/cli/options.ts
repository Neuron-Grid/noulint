import type {
    ReviewDetailLimit,
    ReviewSourceName,
} from "@/src/type/review/source.ts";

type CliAction = "help" | "review" | "version";

export type CliOptions = {
    action: CliAction;
    cwd: string;
    source: ReviewSourceName;
    details?: ReviewDetailLimit;
};

export type CliParseResult =
    | { ok: true; options: CliOptions }
    | { ok: false; message: string };
