import type { ReviewInput } from "@/src/audit/input.ts";
import { assertPartitionContent } from "@/src/audit/mece/partition-plan.ts";
import { buildMecePlan, type MecePlan } from "@/src/audit/mece/plan.ts";
import { assertPlanIntegrity } from "@/src/audit/mece/plan-integrity.ts";
import type { CreateMecePlanOptions } from "@/src/audit/mece/rule-manifest.ts";
import type { SystemOneProviderModelBinding } from "@/src/audit/system-one/model.ts";

export type {
    MeceCertificate,
    MeceCertificateRequest,
} from "@/src/audit/mece/certificate.ts";
export {
    createMeceCertificate,
    verifyMeceCertificate,
} from "@/src/audit/mece/certificate.ts";
export {
    createFailedMeceEvaluations,
    createMeceEvaluation,
    evaluateProviderResult,
    meceEvaluationContext,
    type ProviderResultEvaluation,
} from "@/src/audit/mece/evaluation.ts";
export type {
    AuditEvaluation,
    AuditEvaluationEvidence,
    MeceFailureCode,
} from "@/src/audit/mece/evaluation-evidence.ts";
export { reportedModelOf } from "@/src/audit/mece/evaluation-evidence.ts";
export { createMeceFailureReport } from "@/src/audit/mece/failure-report.ts";
export type {
    ContextPartition,
    ContextPartitionChunk,
    ContextPartitionPlan,
} from "@/src/audit/mece/partition-model.ts";
export type { MecePlan, MecePlannedRequest } from "@/src/audit/mece/plan.ts";
export type { CreateMecePlanOptions } from "@/src/audit/mece/rule-manifest.ts";

export const createMecePlan = (
    input: ReviewInput,
    binding: SystemOneProviderModelBinding,
    options: CreateMecePlanOptions = {},
): MecePlan => {
    const stableInput = structuredClone(input);
    const stableBinding = structuredClone(binding);
    const stableOptions = structuredClone(options);
    const plan = buildMecePlan(stableInput, stableBinding, stableOptions);
    assertPlanIntegrity(plan);
    assertPartitionContent(
        plan.partitionPlans,
        stableInput,
        stableBinding,
        stableOptions.detailFocusPolicy,
    );
    return plan;
};
