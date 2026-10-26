import {
    type Chunk,
    type ContextRecord,
    type Coverage,
    compare,
    digest,
    EXPECTED_SOFT_PARTITION_TARGET_REQUEST_BYTES,
    lineOf,
    type Partition,
    type Rule,
    sameSet,
    sha256,
} from "@/scripts/certificate-verification/verification-shared.ts";
import type { SourceManifest } from "@/src/audit/mece/source-manifest.ts";
import type {
    ContextPartitionPlan,
    MeceCertificate,
} from "@/src/audit/mece.ts";

/** A chunk's range, location and line span must match its source bytes. */
type ChunkVerificationContext = Readonly<{
    certificate: MeceCertificate;
    label: string;
    plan: ContextPartitionPlan;
    bytesById: ReadonlyMap<string, Uint8Array>;
}>;

const chunkRangeIssues = (label: string, chunk: Chunk) => [
    ...(chunk.byteLength === chunk.endByte - chunk.startByte &&
    chunk.id === `${chunk.sourceId}:${chunk.startByte}-${chunk.endByte}`
        ? []
        : [`${label} chunk ${chunk.id} has an invalid range`]),
    ...(chunk.path ===
    (chunk.sourceId === "diff" ? null : chunk.sourceId.slice("file:".length))
        ? []
        : [`${label} chunk ${chunk.id} path differs`]),
];

const chunkLineIssues = (label: string, chunk: Chunk, bytes: Uint8Array) => {
    const aligned = [chunk.startByte, chunk.endByte].every(
        (offset) =>
            offset === 0 ||
            offset === bytes.byteLength ||
            bytes[offset - 1] === 10 ||
            (bytes[offset - 1] === 13 && bytes[offset] !== 10),
    );
    const last = bytes[chunk.endByte - 1];
    const start = chunk.byteLength === 0 ? 0 : lineOf(bytes, chunk.startByte);
    const end =
        chunk.byteLength === 0
            ? 0
            : lineOf(bytes, chunk.endByte) -
              (last === 10 || last === 13 ? 1 : 0);
    return aligned && chunk.startLine === start && chunk.endLine === end
        ? []
        : [`${label} chunk ${chunk.id} line differs`];
};

const chunkIssues = (chunk: Chunk, context: ChunkVerificationContext) => {
    const { certificate, label, plan, bytesById } = context;
    if (!plan.coverage.some(({ sourceId }) => sourceId === chunk.sourceId))
        return [`${label} has an unknown chunk ${chunk.id}`];
    const rangeIssues = chunkRangeIssues(label, chunk);
    if (chunk.sourceId === "diff") {
        const wholeDiff =
            chunk.contentHash ===
                certificate.snapshotManifest.diff?.contentHash &&
            chunk.startByte === 0 &&
            chunk.endByte === certificate.snapshotManifest.diff?.byteLength;
        return wholeDiff
            ? rangeIssues
            : [...rangeIssues, `${label} diff chunk is not the whole diff`];
    }
    const bytes = bytesById.get(chunk.sourceId);
    if (bytes === undefined)
        return [
            ...rangeIssues,
            `${label} chunk ${chunk.id} has no verified source bytes`,
        ];
    const slice = bytes.subarray(chunk.startByte, chunk.endByte);
    return [
        ...rangeIssues,
        ...(slice.byteLength !== chunk.byteLength ||
        sha256(slice) !== chunk.contentHash
            ? [`${label} chunk ${chunk.id} hash differs`]
            : []),
        ...chunkLineIssues(label, chunk, bytes),
    ];
};

/** A pinned source must be whole in every partition; a partitioned one covered without gaps or overlaps. */
const coverageIssues = (
    label: string,
    plan: ContextPartitionPlan,
    covered: Coverage,
) => {
    if (covered.mode === "pinned") {
        const whole = plan.partitions.every(({ chunks }) =>
            chunks.some(
                (chunk) =>
                    chunk.sourceId === covered.sourceId &&
                    chunk.startByte === 0 &&
                    chunk.endByte === covered.byteLength,
            ),
        );
        return whole
            ? []
            : [`${label} pinned ${covered.sourceId} is not whole`];
    }
    const ordered = plan.partitions
        .flatMap(({ chunks }) => chunks)
        .filter(({ sourceId }) => sourceId === covered.sourceId)
        .map(({ startByte, endByte }) => [startByte, endByte] as const)
        .toSorted((left, right) => left[0] - right[0]);
    const scan = ordered.reduce<{ cursor: number; issues: readonly string[] }>(
        ({ cursor, issues }, [start, end]) => ({
            cursor: Math.max(cursor, end),
            issues:
                start === cursor
                    ? issues
                    : [
                          ...issues,
                          `${label} ${start > cursor ? "gap" : "overlap"} in ${covered.sourceId} at byte ${cursor}`,
                      ],
        }),
        { cursor: 0, issues: [] },
    );
    const coversSource =
        scan.cursor === covered.byteLength &&
        ordered.length > 0 &&
        (covered.byteLength !== 0 || ordered.length === 1);
    return coversSource
        ? scan.issues
        : [...scan.issues, `${label} does not cover ${covered.sourceId}`];
};

/** Coverage follows the source subset required by the plan's own obligations. */
const coverageContextIssues = (
    plan: ContextPartitionPlan,
    contexts: readonly ContextRecord[],
) => {
    const first = contexts[0];
    return [
        ...(sameSet(
            plan.obligationIds,
            contexts.map(({ obligationId }) => obligationId),
        )
            ? []
            : ["partition obligations differ from its contexts"]),
        ...(sameSet(
            plan.contextPlanIds,
            contexts.map(({ id }) => id),
        )
            ? []
            : ["partition context IDs differ from its obligations"]),
        ...(first !== undefined &&
        contexts.every(({ sourceIds }) => sameSet(sourceIds, first.sourceIds))
            ? []
            : ["partition contexts require different source sets"]),
        ...(sameSet(
            plan.coverage.map(({ sourceId }) => sourceId),
            first?.sourceIds ?? [],
        )
            ? []
            : ["coverage sources differ from its contexts"]),
    ];
};

/** Successful whole delivery preserves an admitted context without splitting its state. */
const wholeDeliveryMatches = (
    plan: ContextPartitionPlan,
    contexts: readonly ContextRecord[],
) => {
    const first = contexts[0];
    const partition = plan.partitions[0];
    const chunks = (partition?.chunks ?? [])
        .map(({ startLine: _startLine, endLine: _endLine, ...chunk }) => chunk)
        .toSorted((left, right) => compare(left.sourceId, right.sourceId));
    return (
        first !== undefined &&
        plan.evaluationScope === "whole-context" &&
        plan.partitions.length === 1 &&
        partition?.stateHash === first.stateHash &&
        plan.sizingQuestionIds.length === 0 &&
        digest(chunks) ===
            digest(
                first.includedChunks.toSorted((left, right) =>
                    compare(left.sourceId, right.sourceId),
                ),
            ) &&
        contexts.every(
            ({ capability }) =>
                capability.admitted === true && capability.reasons.length === 0,
        )
    );
};

const partitionableBudgetFailure = (context: ContextRecord) =>
    context.capability.admitted === false &&
    context.capability.reasons.length > 0 &&
    context.capability.reasons.every((reason) =>
        [
            "body-limit",
            "input-byte-budget",
            "state-plus-longest-question-budget",
        ].includes(reason),
    ) &&
    context.missingSources.length === 0 &&
    context.dependencyRelations.length === 0 &&
    context.byteCoverage.complete === true;

const partitionableSoftTargetExceeded = (
    context: ContextRecord,
    targetRequestBytes: number,
) =>
    context.capability.admitted === true &&
    context.capability.reasons.length === 0 &&
    context.budget.admitted === true &&
    context.budget.reasons.length === 0 &&
    Number.isSafeInteger(context.budget.requestBytes) &&
    context.budget.requestBytes > targetRequestBytes &&
    context.missingSources.length === 0 &&
    context.dependencyRelations.length === 0 &&
    context.byteCoverage.complete === true;

const validSoftTarget = (plan: ContextPartitionPlan) =>
    plan.targetRequestBytes === undefined ||
    (plan.contextPolicy === "source-partitions" &&
        plan.targetRequestBytes ===
            EXPECTED_SOFT_PARTITION_TARGET_REQUEST_BYTES);

/** Packing needs either a legacy hard-budget failure or a verified soft-target overage. */
const packedDeliveryMatches = (
    plan: ContextPartitionPlan,
    contexts: readonly ContextRecord[],
) => {
    const questions = new Set(contexts.map(({ questionId }) => questionId));
    return (
        plan.evaluationScope === "partition-local" &&
        plan.contextPolicy === "source-partitions" &&
        plan.partitions.length > 0 &&
        plan.sizingQuestionIds.length > 0 &&
        plan.sizingQuestionIds.every((id) => questions.has(id)) &&
        contexts.every(
            (context) =>
                (plan.targetRequestBytes === undefined &&
                    partitionableBudgetFailure(context)) ||
                (plan.targetRequestBytes !== undefined &&
                    (partitionableBudgetFailure(context) ||
                        partitionableSoftTargetExceeded(
                            context,
                            plan.targetRequestBytes,
                        ))),
        )
    );
};

const partitionDeliveryIssues = (
    plan: ContextPartitionPlan,
    contexts: readonly ContextRecord[],
    rules: readonly Rule[],
) => {
    const first = contexts[0];
    const policies = new Map(
        rules.map((rule) => [rule.id, rule.contextPolicy ?? "whole-context"]),
    );
    const sharedContext =
        first !== undefined &&
        plan.scopeId === first.scopeId &&
        (plan.contextPolicy === "whole-context" ||
            plan.contextPolicy === "source-partitions") &&
        contexts.every(
            (context) =>
                context.scopeId === first.scopeId &&
                context.stateHash === first.stateHash &&
                digest(context.missingSources) ===
                    digest(first.missingSources) &&
                digest(context.dependencyRelations) ===
                    digest(first.dependencyRelations) &&
                policies.get(context.ruleId) === plan.contextPolicy &&
                context.budget.admitted === context.capability.admitted &&
                sameSet(context.budget.reasons, context.capability.reasons),
        );
    const methodMatches =
        plan.method === "whole-context"
            ? wholeDeliveryMatches(plan, contexts)
            : plan.method === "source-unit-packing" &&
              packedDeliveryMatches(plan, contexts);
    return validSoftTarget(plan) &&
        sharedContext &&
        methodMatches &&
        plan.admitted === true &&
        plan.reasons.length === 0
        ? []
        : [`partition delivery differs: ${plan.id}`];
};

/** Rule anchors determine the expected evaluation subset; recorded assignments cannot shrink it. */
const assignmentIssues = (
    plan: ContextPartitionPlan,
    contexts: readonly ContextRecord[],
    rules: readonly Rule[],
) => {
    const byId = new Map(rules.map((rule) => [rule.id, rule]));
    const expected = contexts
        .flatMap(({ obligationId, ruleId }) => {
            const anchors = byId.get(ruleId)?.contextAnchors;
            if (anchors === undefined) return [];
            const holding = plan.partitions
                .filter(({ chunks }) =>
                    chunks.some(
                        (chunk) =>
                            chunk.sourceId !== "diff" &&
                            chunk.byteLength > 0 &&
                            anchors.some(
                                (anchor) =>
                                    chunk.path === anchor.path &&
                                    Math.max(
                                        chunk.startLine,
                                        anchor.startLine,
                                    ) <=
                                        Math.min(chunk.endLine, anchor.endLine),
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
                            : plan.partitions.map(({ id }) => id),
                },
            ];
        })
        .toSorted((left, right) =>
            compare(left.obligationId, right.obligationId),
        );
    return digest(expected) === digest(plan.assignments)
        ? []
        : [`partition assignments differ: ${plan.id}`];
};

/** Lengths and hashes come from the source manifest; chunk IDs come from actual ranges. */
const coverageMetadataIssues = (
    manifest: SourceManifest,
    plan: ContextPartitionPlan,
) => {
    const sources = new Map(
        manifest.actualSources.map((source) => [source.id, source]),
    );
    const chunksBySource = Map.groupBy(
        plan.partitions.flatMap(({ chunks }) => chunks),
        ({ sourceId }) => sourceId,
    );
    return plan.coverage.flatMap((covered) => {
        const source =
            covered.sourceId === "diff"
                ? manifest.diff
                : sources.get(covered.sourceId);
        const chunks = chunksBySource.get(covered.sourceId) ?? [];
        const ordered =
            covered.mode === "pinned"
                ? chunks
                : chunks.toSorted(
                      (left, right) =>
                          left.startByte - right.startByte ||
                          left.endByte - right.endByte,
                  );
        const mode =
            plan.method === "source-unit-packing" && covered.sourceId === "diff"
                ? "pinned"
                : "partitioned";
        const matchesSource =
            source !== null &&
            source !== undefined &&
            source.byteLength === covered.byteLength &&
            source.contentHash === covered.contentHash;
        const checks = [
            [matchesSource, "coverage source metadata differs"],
            [covered.mode === mode, "coverage mode differs"],
            [
                digest(covered.chunkIds) ===
                    digest(ordered.map(({ id }) => id)),
                "coverage chunk IDs differ",
            ],
        ] as const;
        return checks.flatMap(([passes, issue]) =>
            passes ? [] : [`${issue}: ${covered.sourceId}`],
        );
    });
};

/** Each recorded dependency's co-location, and the split count, must match the partitions. */
const dependencyIssues = (label: string, plan: ContextPartitionPlan) => {
    const holding = (path: string) =>
        new Set(
            plan.partitions.flatMap(({ chunks }, index) =>
                chunks.some((chunk) => chunk.path === path) ? [index] : [],
            ),
        );
    const edgeIssues = plan.dependencies.edges.flatMap((edge) => {
        const from = holding(edge.from);
        const colocated = [...holding(edge.to)].some((index) =>
            from.has(index),
        );
        return colocated === edge.colocated
            ? []
            : [
                  `${label} dependency ${edge.from} -> ${edge.to} co-location differs`,
              ];
    });
    const splitCount = plan.dependencies.edges.filter(
        ({ colocated }) => !colocated,
    ).length;
    return plan.dependencies.splitCount === splitCount
        ? edgeIssues
        : [...edgeIssues, `${label} split dependency count differs`];
};

export const verifyPartitionPlan = (
    certificate: MeceCertificate,
    plan: ContextPartitionPlan,
    bytesById: ReadonlyMap<string, Uint8Array>,
) => {
    const label = `partition plan ${plan.id}`;
    const { id, ...body } = plan;
    const chunkContext = { certificate, label, plan, bytesById };
    const contexts = certificate.contextPlans.filter(({ obligationId }) =>
        plan.obligationIds.includes(obligationId),
    );
    return [
        ...(id === `partition-plan:${digest(body)}`
            ? []
            : [`${label} ID does not bind its contents`]),
        ...coverageContextIssues(plan, contexts),
        ...assignmentIssues(plan, contexts, certificate.ruleManifest.rules),
        ...partitionDeliveryIssues(
            plan,
            contexts,
            certificate.ruleManifest.rules,
        ),
        ...coverageMetadataIssues(certificate.snapshotManifest, plan),
        ...plan.partitions.flatMap((partition: Partition, index) => [
            ...(partition.index === index
                ? []
                : [`${label} partition ${index} is out of order`]),
            ...(partition.id ===
            `partition:${digest({
                obligationIds: plan.obligationIds,
                index,
                chunks: partition.chunks,
                stateHash: partition.stateHash,
            })}`
                ? []
                : [
                      `${label} partition ${index} ID does not bind its contents`,
                  ]),
            ...partition.chunks.flatMap((chunk) =>
                chunkIssues(chunk, chunkContext),
            ),
        ]),
        ...plan.coverage.flatMap((covered) =>
            coverageIssues(label, plan, covered),
        ),
        ...dependencyIssues(label, plan),
    ];
};
