import type { AuditContextPolicy } from "@/src/audit/audit-rules.ts";
import type { ContextPlan } from "@/src/audit/context-plan.ts";
import type { ContextDependencyCoverage } from "@/src/audit/mece/partition-dependencies.ts";
import type { SystemOneRequest } from "@/src/audit/system-one/model.ts";

export type ContextPartitionChunk = {
    id: string;
    sourceId: string;
    path: string | null;
    startByte: number;
    endByte: number;
    byteLength: number;
    /** 1-based first line, or 0 for an empty source. */
    startLine: number;
    /** 1-based inclusive last line, or 0 for an empty source. */
    endLine: number;
    contentHash: string;
};

export type ContextPartition = {
    id: string;
    index: number;
    chunks: readonly ContextPartitionChunk[];
    stateHash: string;
};

export type ContextPartitionAssignment = {
    obligationId: string;
    partitionIds: readonly string[];
};

export type ContextPartitionCoverage = {
    sourceId: string;
    mode: "partitioned" | "pinned";
    byteLength: number;
    contentHash: string;
    chunkIds: readonly string[];
};

/**
 * Delivery of one or more ContextPlans that share the same required context.
 * `whole-context` sends the original ContextPlan state unchanged. `source-unit-packing`
 * sends line-aligned partitions that cover each partitioned source byte exactly once.
 */
export type ContextPartitionPlan = {
    id: string;
    method: "whole-context" | "source-unit-packing";
    evaluationScope: "whole-context" | "partition-local";
    contextPolicy: AuditContextPolicy;
    /** Soft packing target for the request bundle used to size partitions, when configured. */
    targetRequestBytes?: number;
    scopeId: string;
    contextPlanIds: readonly string[];
    obligationIds: readonly string[];
    sizingQuestionIds: readonly string[];
    coverage: readonly ContextPartitionCoverage[];
    dependencies: ContextDependencyCoverage;
    /** Anchored obligations and the partitions holding their anchors; others use every partition. */
    assignments: readonly ContextPartitionAssignment[];
    partitions: readonly ContextPartition[];
    admitted: boolean;
    reasons: readonly string[];
};

export type PlannedContextPartitions = {
    plan: ContextPartitionPlan;
    contexts: readonly ContextPlan[];
    /** Request state for each partition, aligned by partition index. */
    states: readonly SystemOneRequest["state"][];
};
