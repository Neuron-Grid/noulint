import type {
    AuditContextAnchor,
    AuditRuleDefinition,
} from "@/src/audit/audit-rules.ts";
import type { ContextPlan } from "@/src/audit/context-plan.ts";
import { compareStrings } from "@/src/audit/coverage/value.ts";
import type {
    ContextPartition,
    ContextPartitionAssignment,
    ContextPartitionPlan,
} from "@/src/audit/mece/partition-model.ts";

type RuleContext = Pick<
    AuditRuleDefinition,
    "contextPolicy" | "contextAnchors"
>;

/**
 * Assigns each anchored obligation to the partitions whose chunks contain an
 * anchored line. If no partition holds an anchor (for example, a deleted file
 * visible only in a pinned diff), the obligation is asked in every partition.
 */
export const assignmentsFor = (
    contexts: readonly Pick<ContextPlan, "obligationId" | "ruleId">[],
    partitions: readonly Pick<ContextPartition, "id" | "chunks">[],
    ruleFor: (ruleId: string) => RuleContext,
): ContextPartitionAssignment[] =>
    contexts
        .flatMap(({ obligationId, ruleId }) => {
            const anchors: readonly AuditContextAnchor[] =
                ruleFor(ruleId).contextAnchors ?? [];
            if (anchors.length === 0) return [];
            const holding = partitions
                .filter(({ chunks }) =>
                    anchors.some((anchor) =>
                        chunks.some(
                            (chunk) =>
                                chunk.path === anchor.path &&
                                chunk.byteLength > 0 &&
                                chunk.startLine <= anchor.endLine &&
                                anchor.startLine <= chunk.endLine,
                        ),
                    ),
                )
                .map(({ id }) => id);
            return [
                {
                    obligationId,
                    partitionIds:
                        holding.length > 0
                            ? holding
                            : partitions.map(({ id }) => id),
                },
            ];
        })
        .toSorted((left, right) =>
            compareStrings(left.obligationId, right.obligationId),
        );

/** The partitions in which one obligation is asked. */
export const assignedPartitionIds = (
    partitionPlan: Pick<ContextPartitionPlan, "assignments" | "partitions">,
    obligationId: string,
) =>
    partitionPlan.assignments.find(
        (assignment) => assignment.obligationId === obligationId,
    )?.partitionIds ?? partitionPlan.partitions.map(({ id }) => id);
