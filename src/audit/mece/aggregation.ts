import { compareStrings, hashJson } from "@/src/audit/coverage/value.ts";
import {
    type AuditEvaluation,
    evaluationKey,
    plannedEvaluationKeys,
} from "@/src/audit/mece/evaluation-evidence.ts";
import { assignedPartitionIds } from "@/src/audit/mece/partition-plan.ts";
import type { MecePlan } from "@/src/audit/mece/plan.ts";
import type { ReviewStatus } from "@/src/audit/verdict.ts";
import { classify } from "@/src/audit/verdict.ts";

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

/** Indexes evaluations by (obligation, partition); duplicates and unplanned pairs throw. */
const evaluationsByPair = (
    plan: MecePlan,
    evaluations: readonly AuditEvaluation[],
) => {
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
    const planned = new Set(plannedEvaluationKeys(plan));
    if (
        byKey.size !== planned.size ||
        [...byKey.keys()].some((key) => !planned.has(key))
    )
        throw new Error(
            "MECE aggregation received an unknown or missing partition evaluation.",
        );
    return byKey;
};

/**
 * The answered result of one obligation in each partition it is assigned to, in
 * partition order. Each recorded status must be the classification of its probability.
 */
const partitionResultsFor = (
    partitionPlan: MecePlan["partitionPlans"][number],
    obligationId: string,
    byKey: ReadonlyMap<string, AuditEvaluation>,
) => {
    const assigned = assignedPartitionIds(partitionPlan, obligationId);
    return partitionPlan.partitions
        .filter(({ id }) => assigned.includes(id))
        .map((partition): MecePartitionResult => {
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
            if (evaluation.status !== classify(evaluation.probability)) {
                throw new Error(
                    `MECE obligation ${obligationId} has a partition status that does not match its probability.`,
                );
            }
            return {
                partitionId: partition.id,
                requestId: evaluation.requestId,
                probability: evaluation.probability,
                status: evaluation.status,
            };
        });
};

/** Takes the maximum partition probability; the partitions holding it are decisive. */
const maximumResult = (
    obligationId: string,
    partitionPlanId: string,
    partitions: readonly MecePartitionResult[],
): MeceAggregatedResult => {
    if (partitions.length === 0)
        throw new Error(
            `MECE obligation ${obligationId} has no partition answers.`,
        );
    const probability = Math.max(
        ...partitions.map((result) => result.probability),
    );
    if (!Number.isFinite(probability))
        throw new Error(
            `MECE obligation ${obligationId} has a non-finite partition answer.`,
        );
    return {
        obligationId,
        partitionPlanId,
        probability,
        status: classify(probability),
        partitionCount: partitions.length,
        decisivePartitionIds: partitions
            .filter((result) => result.probability === probability)
            .map(({ partitionId }) => partitionId),
        partitionResultsHash: hashJson(partitions),
    };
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
    const byKey = evaluationsByPair(plan, evaluations);
    return plan.partitionPlans
        .flatMap((partitionPlan) =>
            partitionPlan.obligationIds.map((obligationId) =>
                maximumResult(
                    obligationId,
                    partitionPlan.id,
                    partitionResultsFor(partitionPlan, obligationId, byKey),
                ),
            ),
        )
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        );
};
