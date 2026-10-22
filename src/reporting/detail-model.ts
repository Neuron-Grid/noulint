import type {
    ReviewDetailResult as AuditDetailResult,
    ReviewDetailSelection as AuditDetailSelection,
    ReviewDetailTarget as AuditDetailTarget,
} from "@/src/audit/details/model.ts";
import type { ReviewRow } from "@/src/reporting/row.ts";

export type ReviewDetailTarget = Omit<AuditDetailTarget, "row"> & {
    row: ReviewRow;
};

export type ReviewDetailSelection = Omit<AuditDetailSelection, "targets"> & {
    targets: ReviewDetailTarget[];
};

export type ReviewDetailResult<
    Target extends AuditDetailTarget = ReviewDetailTarget,
> = AuditDetailResult<Target>;
