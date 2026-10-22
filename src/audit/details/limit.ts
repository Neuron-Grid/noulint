import type { ReviewDetailLimit } from "@/src/audit/input.ts";

/** True for `all` or a non-negative safe integer. */
export const isDetailLimit = (limit: unknown): limit is ReviewDetailLimit =>
    limit === "all" ||
    (typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0);

/** Rejects invalid detail limits before any review request is sent. */
export const validateDetailLimit = (limit: ReviewDetailLimit) => {
    if (!isDetailLimit(limit)) {
        throw new Error(
            "--details requires a non-negative safe integer or all.",
        );
    }
};
