import { assertPartitionContent } from "@/src/review/mece/partition-plan.ts";
import { buildMecePlan, type MecePlan } from "@/src/review/mece/plan.ts";
import { assertPlanIntegrity } from "@/src/review/mece/plan-integrity.ts";
import type { CreateMecePlanOptions } from "@/src/review/mece/rule-manifest.ts";
import type { ReviewInput } from "@/src/type/review/source.ts";
import type { SystemOneProviderModelBinding } from "@/src/type/review/system-one.ts";

export type {
    MeceCertificate,
    MeceCertificateRequest,
} from "@/src/review/mece/certificate.ts";
export {
    createMeceCertificate,
    verifyMeceCertificate,
} from "@/src/review/mece/certificate.ts";
export {
    createFailedMeceEvaluations,
    createMeceEvaluation,
    evaluateProviderResult,
    meceEvaluationContext,
    type ProviderResultEvaluation,
} from "@/src/review/mece/evaluation.ts";
export type {
    AuditEvaluation,
    AuditEvaluationEvidence,
    MeceFailureCode,
} from "@/src/review/mece/evaluation-evidence.ts";
export { reportedModelOf } from "@/src/review/mece/evaluation-evidence.ts";
export { createMeceFailureReport } from "@/src/review/mece/failure-report.ts";
export type {
    ContextPartition,
    ContextPartitionChunk,
    ContextPartitionPlan,
} from "@/src/review/mece/partition-plan.ts";
export type { MecePlan, MecePlannedRequest } from "@/src/review/mece/plan.ts";
export type { CreateMecePlanOptions } from "@/src/review/mece/rule-manifest.ts";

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
