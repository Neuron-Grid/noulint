import type {
    Fetch,
    ReviewClientOptions,
} from "@/src/adapters/providers/options.ts";
import type {
    ReviewDetailLimit,
    ReviewInput,
    ReviewSourceName,
} from "@/src/audit/input.ts";
import type { ReviewConnectionOptions } from "@/src/config/model.ts";
import type { ReviewOutput } from "@/src/reporting/model.ts";

export type ReviewOptions = ReviewConnectionOptions & {
    cwd: string;
    source: ReviewSourceName;
    details?: ReviewDetailLimit;
    /** Optional new certificate bundle path; never overwritten. */
    certificatePath?: string;
    experimentalOptIn?: boolean;
    /** Receives every report line; defaults to the matching console method. */
    output?: ReviewOutput;
    /** HTTP transport for provider requests; defaults to the global fetch. */
    fetch?: Fetch;
};

export type ReviewRequestOptions = ReviewClientOptions & {
    input: ReviewInput;
    details?: ReviewDetailLimit;
};
