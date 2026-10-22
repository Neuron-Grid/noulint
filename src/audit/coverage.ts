export type {
    AuditAggregatedResult,
    AuditRequestEvidence,
} from "@/src/audit/coverage/certificate.ts";
export { createAuditCertificate } from "@/src/audit/coverage/certificate.ts";
export { AuditIntegrityError } from "@/src/audit/coverage/integrity.ts";
export {
    createAuditPlan,
    obligationsForInput,
    validateCoreRanges,
} from "@/src/audit/coverage/plan.ts";
export { checkCoreRanges } from "@/src/audit/coverage/ranges.ts";
export { canonicalJson, hash, hashJson } from "@/src/audit/coverage/value.ts";
export { deepFreeze } from "@/src/audit/immutable.ts";
