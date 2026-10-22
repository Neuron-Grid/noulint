import type { ReviewDetailLimit } from "@/src/audit/input.ts";

export type ReviewInputCollectionOptions = {
    details?: ReviewDetailLimit;
    /** Retain all collected source bytes and attach an immutable source snapshot. */
    completeContext?: boolean;
    /**
     * The `GIT_EXTERNAL_DIFF` value inherited by Git subprocesses. Only a
     * non-complete detail collection uses Git's configurable diff, so only it
     * needs this to mark driver-generated diffs as unanchored; absent means unset.
     */
    gitExternalDiff?: string;
};
