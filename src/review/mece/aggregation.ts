import { classify } from "@/src/review/analysis.ts";
import { compareStrings, hashJson } from "@/src/review/audit/value.ts";
import type { ReviewStatus } from "@/src/type/review/outcome.ts";
import {
    type AuditEvaluation,
    evaluationKey,
    plannedEvaluationKeys,
} from "./evaluation-evidence.ts";
import { assignedPartitionIds } from "./partition-plan.ts";
import type { MecePlan } from "./plan.ts";

/** The aggregation rule recorded in certificates. */
export const MECE_AGGREGATION_METHOD = "max-over-partitions" as const;

export type MecePartitionResult = {
    partitionId: string;
    requestId: string;
    probability: number;
    status: ReviewStatus;
};

/** One final obligation result, bound to every partition answer it was derived from. */
export type MeceAggregatedResult = {
    obligationId: string;
    partitionPlanId: string;
    probability: number;
    status: ReviewStatus;
    partitionCount: number;
    /** Partitions whose answer equals the maximum; their chunks locate the evidence. */
    decisivePartitionIds: readonly string[];
    /** Hash of the ordered per-partition results that the maximum was taken over. */
    partitionResultsHash: string;
};

/**
 * Aggregates exactly one answered evaluation per planned (obligation, partition)
 * pair; an anchored obligation is planned only in its assigned partitions.
 * The obligation probability is the maximum partition probability, so a
 * violation found in any partition is kept and an uncertain partition is never
 * lowered to PASS. Missing, duplicate, unknown, or failed partition evaluations
 * throw; no partial result is aggregated.
 * @param plan Immutable MECE plan that defines the partition universe.
 * @param evaluations Evaluations for the plan, one per obligation and partition.
 */
export const aggregateMeceEvaluations = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
): MeceAggregatedResult[] => {
    const byKey = new Map<string, AuditEvaluation>();
    for (const evaluation of evaluations) {
        const key = evaluationKey(
            evaluation.obligationId,
            evaluation.partitionId,
        );
        if (byKey.has(key))
            throw new Error(
                "MECE aggregation received a duplicate partition evaluation.",
            );
        byKey.set(key, evaluation);
    }
    const plannedPairs = plannedEvaluationKeys(plan).length;
    if (byKey.size !== plannedPairs)
        throw new Error(
            "MECE aggregation received an unknown or missing partition evaluation.",
        );
    return plan.partitionPlans
        .flatMap((partitionPlan) =>
            partitionPlan.obligationIds.map((obligationId) => {
                const assigned = assignedPartitionIds(
                    partitionPlan,
                    obligationId,
                );
                const partitions = partitionPlan.partitions
                    .filter(({ id }) => assigned.includes(id))
                    .map((partition) => {
                        const evaluation = byKey.get(
                            evaluationKey(obligationId, partition.id),
                        );
                        if (evaluation === undefined)
                            throw new Error(
                                `MECE obligation ${obligationId} is missing a partition evaluation.`,
                            );
                        if (
                            evaluation.status === "ERROR" ||
                            evaluation.questionState !== "answered" ||
                            evaluation.partitionPlanId !== partitionPlan.id
                        ) {
                            throw new Error(
                                `MECE obligation ${obligationId} has a failed or unbound partition evaluation.`,
                            );
                        }
                        return {
                            partitionId: partition.id,
                            requestId: evaluation.requestId,
                            probability: evaluation.probability,
                            status: evaluation.status,
                        } satisfies MecePartitionResult;
                    });
                const probability = Math.max(
                    ...partitions.map((result) => result.probability),
                );
                if (!Number.isFinite(probability))
                    throw new Error(
                        `MECE obligation ${obligationId} has no partition answers.`,
                    );
                return {
                    obligationId,
                    partitionPlanId: partitionPlan.id,
                    probability,
                    status: classify(probability),
                    partitionCount: partitions.length,
                    decisivePartitionIds: partitions
                        .filter((result) => result.probability === probability)
                        .map(({ partitionId }) => partitionId),
                    partitionResultsHash: hashJson(partitions),
                } satisfies MeceAggregatedResult;
            }),
        )
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        );
};
