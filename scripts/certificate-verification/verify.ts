import { createHash } from "node:crypto";
import type { SourceManifest } from "@/src/audit/mece/source-manifest.ts";
import type {
    ContextPartitionPlan,
    MeceCertificate,
} from "@/src/audit/mece.ts";

/**
 * Independent offline verification of a published certificate bundle.
 * It re-implements canonical hashing, coverage, binding, and
 * aggregation check instead of calling the audit core, so a defect in the
 * core cannot also hide itself here. Only types are imported from `src`.
 */

/** A checkout read: the file's bytes, a missing file, or why the file could not be read. */
export type CheckoutRead =
    | { kind: "file"; bytes: Uint8Array }
    | { kind: "missing" }
    | { kind: "unreadable"; problem: string };
type SourceReader = (path: string) => CheckoutRead;
type Evaluation = MeceCertificate["evaluations"][number];
type RequestRecord = MeceCertificate["requests"][number];
type Obligation = MeceCertificate["obligations"][number];
type Rule = MeceCertificate["ruleManifest"]["rules"][number];
type ContextRecord = MeceCertificate["contextPlans"][number];
type Partition = ContextPartitionPlan["partitions"][number];
type UsageAttempt = MeceCertificate["usage"]["attempts"][number];
type CertificateBinding = Extract<MeceCertificate, { version: 3 }>["binding"];

const EXPECTED_SOFT_PARTITION_TARGET_REQUEST_BYTES = 24_000;

export type CertificateSummary = {
    planId: string;
    planHash: string;
    snapshotHash: string;
    certificateHash: string;
    sources: number;
    sourceBytes: number;
    obligations: number;
    partitionPlans: number;
    partitions: number;
    requests: number;
    evaluations: number;
    splitDependencies: number;
    dependencies: number;
    readiness: string;
};

export type BundleVerification =
    | { status: "verified"; certificates: readonly CertificateSummary[] }
    | { status: "failed"; issues: readonly string[] };

const compare = (left: string, right: string) =>
    left < right ? -1 : left > right ? 1 : 0;

const canonical = (value: unknown): string => {
    if (value === null || typeof value !== "object")
        return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    return `{${Object.entries(value)
        .sort(([left], [right]) => compare(left, right))
        .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
        .join(",")}}`;
};

const sha256 = (value: string | Uint8Array) =>
    createHash("sha256").update(value).digest("hex");

const digest = (value: unknown) => sha256(canonical(value));

const classify = (probability: number) =>
    probability >= 0.9
        ? "BLOCK"
        : probability >= 0.7
          ? "WARN"
          : probability <= 0.3
            ? "PASS"
            : "UNCERTAIN";

const sameSet = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length &&
    new Set(left).size === left.length &&
    left.every((value) => right.includes(value));

const pairKey = (obligationId: string, partitionId: string) =>
    `${obligationId}\u0000${partitionId}`;

const lineOf = (bytes: Uint8Array, offset: number) =>
    Buffer.from(bytes.subarray(0, offset))
        .toString("utf8")
        .split(/\r\n|\r|\n/u).length;

const assignedTo = (plan: ContextPartitionPlan, obligationId: string) =>
    plan.assignments.find((item) => item.obligationId === obligationId)
        ?.partitionIds ?? plan.partitions.map(({ id }) => id);

type Chunk = Partition["chunks"][number];
type Coverage = ContextPartitionPlan["coverage"][number];

type SourceRead =
    | { kind: "issue"; issue: string }
    | { kind: "read"; id: string; bytes: Uint8Array };

type ActualSource =
    MeceCertificate["snapshotManifest"]["actualSources"][number];

/** One source's checkout read: its bytes when they match the certificate, otherwise an issue. */
const sourceRead = (source: ActualSource, read: CheckoutRead): SourceRead => {
    switch (read.kind) {
        case "unreadable":
            return {
                kind: "issue",
                issue: `source ${read.problem}: ${source.path}`,
            };
        case "missing":
            return {
                kind: "issue",
                issue: `source is missing: ${source.path}`,
            };
        case "file":
            return read.bytes.byteLength === source.byteLength &&
                sha256(read.bytes) === source.contentHash
                ? { kind: "read", id: source.id, bytes: read.bytes }
                : {
                      kind: "issue",
                      issue: `source differs from the certificate: ${source.path}`,
                  };
    }
};

/** An attached snapshot must bind the same classified sources and file hashes. */
const snapshotIssues = (manifest: SourceManifest) => {
    const snapshot = manifest.snapshot;
    if (snapshot === null) return [];
    if (snapshot === undefined) return ["source snapshot is missing"];
    const { hash, inputHash: _inputHash, ...metadata } = snapshot;
    const filesByPath = new Map(
        snapshot.files.map((file) => [file.path, file]),
    );
    return [
        ...(digest(metadata) === hash
            ? []
            : ["snapshot metadata hash differs"]),
        ...(snapshot.version === 1 &&
        snapshot.source === manifest.source &&
        hash === manifest.snapshotHash &&
        snapshot.diffHash === (manifest.diff?.contentHash ?? sha256(""))
            ? []
            : ["snapshot identity bindings differ"]),
        ...(sameSet(snapshot.expectedSources, manifest.expectedSources)
            ? []
            : ["snapshot expected sources differ from the manifest"]),
        ...(sameSet(
            snapshot.files.map(({ path }) => path),
            manifest.actualSources.map(({ path }) => path),
        )
            ? []
            : ["snapshot file paths differ from actual sources"]),
        ...(sameSet(
            snapshot.exclusions.map(({ path, reason }) =>
                JSON.stringify([path, reason]),
            ),
            manifest.exclusions.map(({ path, reason }) =>
                JSON.stringify([path, reason]),
            ),
        )
            ? []
            : ["snapshot exclusions differ from source classifications"]),
        ...(manifest.actualSources.every(
            ({ path, contentHash }) =>
                filesByPath.get(path)?.contentHash === contentHash,
        )
            ? []
            : ["snapshot file hashes differ from actual sources"]),
    ];
};

/** Every expected source must be classified exactly once and bound by its manifest. */
const sourceManifestIssues = (manifest: SourceManifest) => {
    const { hash, ...body } = manifest;
    const { snapshot: _snapshot, snapshotHash, ...universe } = body;
    const classified = [
        ...manifest.actualSources.map(({ path }) => path),
        ...manifest.exclusions.map(({ path }) => path),
    ];
    return [
        ...(digest(body) === hash ? [] : ["source manifest hash differs"]),
        ...(sameSet(manifest.expectedSources, classified)
            ? []
            : ["source classifications differ from expected sources"]),
        ...(new Set(manifest.changedPaths).size ===
            manifest.changedPaths.length &&
        manifest.changedPaths.every(
            (path) =>
                path.trim().length > 0 &&
                manifest.expectedSources.includes(path),
        )
            ? []
            : ["changed source paths are invalid"]),
        ...(manifest.actualSources.every(
            ({ id, path }) => path.trim().length > 0 && id === `file:${path}`,
        )
            ? []
            : ["source IDs do not match their paths"]),
        ...(manifest.snapshot !== null || digest(universe) === snapshotHash
            ? []
            : ["source universe hash differs"]),
        ...snapshotIssues(manifest),
    ];
};

/** Reads each classified source; a missing or changed source has no verified bytes. */
const verifySources = (
    certificate: MeceCertificate,
    readSource: SourceReader,
) => {
    const read = certificate.snapshotManifest.actualSources.map((source) =>
        sourceRead(source, readSource(source.path)),
    );
    return {
        issues: [
            ...sourceManifestIssues(certificate.snapshotManifest),
            ...read.flatMap((item) =>
                item.kind === "issue" ? [item.issue] : [],
            ),
        ],
        bytesById: new Map(
            read.flatMap((item) =>
                item.kind === "read" ? [[item.id, item.bytes] as const] : [],
            ),
        ),
    };
};

const contextSourceIndex = (manifest: SourceManifest) => {
    const sources = new Map<
        string,
        Pick<ActualSource, "byteLength" | "contentHash" | "truncated"> & {
            path: string | null;
        }
    >(manifest.actualSources.map((source) => [source.id, source]));
    if (manifest.diff !== null)
        sources.set("diff", { ...manifest.diff, path: null, truncated: false });
    return {
        source: manifest.source,
        actualPaths: new Set(manifest.actualSources.map(({ path }) => path)),
        expectedPaths: new Set(manifest.expectedSources),
        sources,
    };
};

const expandContextSource = (
    source: string,
    obligation: Obligation,
    index: ReturnType<typeof contextSourceIndex>,
) => {
    if (source === "@target" || source === "@all")
        return [
            ...index.actualPaths,
            ...(index.source === "project" ? [] : ["@diff"]),
        ];
    if (source !== "@file") return [source];
    if (obligation.filePath === undefined)
        throw new Error("A context uses @file outside a file obligation.");
    return [obligation.filePath];
};

const resolveContextSources = (
    requiredSources: readonly string[],
    index: ReturnType<typeof contextSourceIndex>,
) => {
    if (
        !requiredSources.every((source) =>
            source === "@diff"
                ? index.source !== "project" && index.sources.has("diff")
                : index.expectedPaths.has(source),
        )
    )
        throw new Error(
            "A context requires an unknown or unsupported snapshot source.",
        );
    return {
        requiredSources,
        sourceIds: requiredSources.flatMap((source) =>
            source === "@diff"
                ? ["diff"]
                : index.actualPaths.has(source)
                  ? [`file:${source}`]
                  : [],
        ),
        missingSources: requiredSources.filter(
            (source) => source !== "@diff" && !index.actualPaths.has(source),
        ),
    };
};

/** Required sources come from rule applicability, independently of recorded context evidence. */
const contextRequirementsFor = (
    rule: Rule,
    obligation: Obligation,
    index: ReturnType<typeof contextSourceIndex>,
) => {
    const relation =
        rule.scope === "relation"
            ? rule.dependencyRelations.find(
                  ({ id }) => id === obligation.relationId,
              )
            : undefined;
    if (
        (rule.scope === "relation" && relation === undefined) ||
        (rule.scope !== "relation" && rule.dependencyRelations.length > 0)
    )
        throw new Error(
            `Rule ${rule.id} has unsupported context dependencies.`,
        );
    const requested =
        relation === undefined
            ? rule.requiredSources.flatMap((source) =>
                  expandContextSource(source, obligation, index),
              )
            : [...rule.requiredSources, relation.from, relation.to];
    const requiredSources = [
        ...new Set([
            ...(obligation.filePath === undefined ? [] : [obligation.filePath]),
            ...requested,
            ...(index.source === "project" ? [] : ["@diff"]),
        ]),
    ].toSorted(compare);
    return {
        ...resolveContextSources(requiredSources, index),
        dependencyRelations: (relation === undefined
            ? rule.dependencyRelations
            : [relation]
        ).toSorted((left, right) => compare(left.id, right.id)),
    };
};

const contextIdentityIssues = (
    context: ContextRecord,
    obligation: Obligation,
) => {
    const {
        id,
        budget: _budget,
        capability: _capability,
        byteCoverage: _coverage,
        ...identity
    } = context;
    return id === `context:${digest(identity)}` &&
        context.ruleId === obligation.ruleId &&
        context.questionId === obligation.questionId &&
        context.scopeId === obligation.scopeId
        ? []
        : [`context identity differs: ${context.obligationId}`];
};

const contextSourceIssues = (
    context: ContextRecord,
    expected: ReturnType<typeof contextRequirementsFor>,
) => {
    const checks = [
        [
            sameSet(expected.requiredSources, context.requiredSources),
            "context required sources differ",
        ],
        [
            sameSet(expected.sourceIds, context.sourceIds),
            "context source IDs differ",
        ],
        [
            sameSet(expected.missingSources, context.missingSources),
            "context missing sources differ",
        ],
        [
            expected.missingSources.length === 0,
            "context requires missing sources",
        ],
        [
            digest(expected.dependencyRelations) ===
                digest(
                    context.dependencyRelations.toSorted((left, right) =>
                        compare(left.id, right.id),
                    ),
                ),
            "context dependency relations differ",
        ],
    ] as const;
    return checks.flatMap(([passes, issue]) =>
        passes ? [] : [`${issue}: ${context.obligationId}`],
    );
};

const contextCoverageIssues = (
    context: ContextRecord,
    expected: ReturnType<typeof contextRequirementsFor>,
    index: ReturnType<typeof contextSourceIndex>,
) => {
    const validChunks =
        sameSet(
            expected.sourceIds,
            context.includedChunks.map(({ sourceId }) => sourceId),
        ) &&
        context.includedChunks.every((chunk) => {
            const source = index.sources.get(chunk.sourceId);
            return (
                source !== undefined &&
                chunk.startByte === 0 &&
                chunk.endByte === source.byteLength &&
                chunk.byteLength === source.byteLength &&
                chunk.contentHash === source.contentHash &&
                chunk.path === source.path &&
                chunk.id === `${chunk.sourceId}:0-${source.byteLength}`
            );
        });
    const total = expected.sourceIds.reduce(
        (sum, id) => sum + (index.sources.get(id)?.byteLength ?? 0),
        0,
    );
    const complete =
        validChunks &&
        expected.missingSources.length === 0 &&
        expected.sourceIds.every(
            (id) => index.sources.get(id)?.truncated === false,
        );
    return [
        ...(validChunks
            ? []
            : [`context chunks differ: ${context.obligationId}`]),
        ...(complete &&
        context.byteCoverage.complete === complete &&
        context.byteCoverage.coveredBytes === total &&
        context.byteCoverage.totalBytes === total
            ? []
            : [`context byte coverage differs: ${context.obligationId}`]),
    ];
};

const contextIssues = (certificate: MeceCertificate) => {
    const index = contextSourceIndex(certificate.snapshotManifest);
    const obligations = new Map(
        certificate.obligations.map((obligation) => [
            obligation.id,
            obligation,
        ]),
    );
    const rules = new Map(
        certificate.ruleManifest.rules.map((rule) => [rule.id, rule]),
    );
    return certificate.contextPlans.flatMap((context) => {
        const obligation = obligations.get(context.obligationId);
        const rule =
            obligation === undefined ? undefined : rules.get(obligation.ruleId);
        if (obligation === undefined || rule === undefined || !rule.enabled)
            return [`context identity differs: ${context.obligationId}`];
        try {
            const expected = contextRequirementsFor(rule, obligation, index);
            return [
                ...contextIdentityIssues(context, obligation),
                ...contextSourceIssues(context, expected),
                ...contextCoverageIssues(context, expected, index),
            ];
        } catch (error) {
            return [
                `context requirements are invalid: ${context.obligationId}: ${error instanceof Error ? error.message : "unknown"}`,
            ];
        }
    });
};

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

const verifyPartitionPlan = (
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

const requestLocationIssues = (
    request: RequestRecord,
    planId: string,
    located: { plan: ContextPartitionPlan; partition: Partition } | undefined,
) => {
    const id = `request:${digest({
        planId,
        partitionPlanId: request.partitionPlanId,
        partitionId: request.partitionId,
        obligationIds: request.obligationIds,
        contextPlanIds: request.contextPlanIds,
    })}`;
    return [
        ...(request.id === id ? [] : [`request ID differs: ${request.id}`]),
        ...(located !== undefined &&
        located.plan.id === request.partitionPlanId &&
        located.plan.scopeId === request.scopeId &&
        located.partition.stateHash === request.stateHash
            ? []
            : [`request ${request.id} is not bound to its partition`]),
    ];
};

/** Each request must be bound to its partition state and hash exactly its answers. */
const requestIssues = (certificate: MeceCertificate) => {
    const contextByObligation = new Map(
        certificate.contextPlans.map(({ obligationId, id }) => [
            obligationId,
            id,
        ]),
    );
    const evaluationsByRequest = Map.groupBy(
        certificate.evaluations,
        ({ requestId }) => requestId,
    );
    const partitionById = new Map(
        certificate.partitionPlans.flatMap((plan) =>
            plan.partitions.map((partition) => [
                partition.id,
                { plan, partition },
            ]),
        ),
    );
    return certificate.requests.flatMap((request) => {
        const located = partitionById.get(request.partitionId);
        const contexts = request.obligationIds.map((id) =>
            contextByObligation.get(id),
        );
        const answers = (evaluationsByRequest.get(request.id) ?? [])
            .flatMap((evaluation: Evaluation) =>
                evaluation.questionState === "answered"
                    ? [
                          {
                              questionId: evaluation.questionId,
                              probability: evaluation.probability,
                          },
                      ]
                    : [],
            )
            .toSorted((left, right) =>
                compare(left.questionId, right.questionId),
            );
        return [
            ...requestLocationIssues(request, certificate.planId, located),
            ...(contexts.every((id) => id !== undefined) &&
            sameSet(contexts, request.contextPlanIds)
                ? []
                : [
                      `request ${request.id} context plans differ from its obligations`,
                  ]),
            ...(digest(answers) === request.responseHash
                ? []
                : [`request ${request.id} response hash differs`]),
        ];
    });
};

/** Each partition must be asked exactly the obligations assigned to it, once. */
const partitionAskIssues = (certificate: MeceCertificate) =>
    certificate.partitionPlans.flatMap((plan) =>
        plan.partitions.flatMap((partition) => {
            const expected = plan.obligationIds.filter((obligationId) =>
                assignedTo(plan, obligationId).includes(partition.id),
            );
            const asked = certificate.requests
                .filter(({ partitionId }) => partitionId === partition.id)
                .flatMap(({ obligationIds }) => obligationIds);
            return sameSet(expected, asked)
                ? []
                : [
                      `partition ${partition.id} does not ask its obligations once`,
                  ];
        }),
    );

const nonblankString = (value: unknown): value is string =>
    typeof value === "string" && value.trim().length > 0;

const validCertificateModelName = (value: string) =>
    value.length > 0 && value.trim() === value && !/[\p{Cc}]/u.test(value);

const certificateHasKeys = (
    value: object,
    required: readonly string[],
    optional: readonly string[] = [],
) => {
    const keys = Object.keys(value);
    return (
        required.every((key) => keys.includes(key)) &&
        keys.every((key) => required.includes(key) || optional.includes(key))
    );
};

const customRetryStatuses = Array.from(
    { length: 500 },
    (_, index) => index + 100,
).filter((status) => status !== 200);
const managedHeaderNames = new Set([
    "authorization",
    "content-type",
    "accept",
    "host",
    "content-length",
    "content-encoding",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "te",
    "trailer",
    "upgrade",
    "expect",
]);

const validCertificateResponseModel = (binding: CertificateBinding) =>
    binding.responseModel.match === "exact"
        ? certificateHasKeys(binding.responseModel, ["match", "model"]) &&
          validCertificateModelName(binding.responseModel.model)
        : binding.responseModel.match === "prefix" &&
          certificateHasKeys(binding.responseModel, ["match", "prefix"]) &&
          validCertificateModelName(binding.responseModel.prefix);

const validCertificateBaseUrl = (baseUrl: string) => {
    if (!URL.canParse(baseUrl)) return false;
    const url = new URL(baseUrl);
    return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.search === "" &&
        url.hash === "" &&
        !/[?#]/u.test(baseUrl) &&
        !/[\s\p{Cc}\\]/u.test(baseUrl) &&
        url.href.replace(/\/+$/u, "") === baseUrl
    );
};

const validCertificateHeaders = (binding: CertificateBinding) => {
    const { http, environment } = binding.definition?.headerNames ?? {
        http: [],
        environment: [],
    };
    const validNames = (names: readonly string[]) =>
        names.every(
            (name, index) =>
                /^[!#$%&'*+.^_`|~0-9a-z-]+$/u.test(name) &&
                !managedHeaderNames.has(name) &&
                !name.startsWith("proxy-") &&
                names.indexOf(name) === index,
        );
    return (
        certificateHasKeys(binding.definition?.headerNames ?? {}, [
            "http",
            "environment",
        ]) &&
        validNames(http) &&
        validNames(environment) &&
        digest(http) === digest(http.toSorted()) &&
        digest(environment) === digest(environment.toSorted()) &&
        http.every((name) => !environment.includes(name))
    );
};

const validCertificateBindingShape = (binding: CertificateBinding) =>
    certificateHasKeys(
        binding,
        [
            "providerId",
            "modelId",
            "requestModel",
            "responseModel",
            "questionIdStrategy",
            "capabilities",
            "definition",
        ],
        ["catalogModel"],
    );

const validCertificateCapabilityShape = (binding: CertificateBinding) => {
    const { capabilities } = binding;
    return (
        certificateHasKeys(capabilities, [
            "capabilityVersion",
            "providerId",
            "modelId",
            "modelFamily",
            "modelVersion",
            "providerVersion",
            "supportedQuestionTypes",
            "requiredCapabilities",
            "maxQuestions",
            "maxBodyBytes",
            "maxResponseBytes",
            "maxInputBytes",
            "contextWindowTokens",
            "contextSafetyMarginTokens",
            "maxStatePlusLongestQuestionTokens",
            "stateQuestionSafetyMarginTokens",
            "modalities",
            "inputFormats",
            "timeoutMs",
            "retry",
            "usage",
            "conformance",
            "limitations",
            "readiness",
        ]) &&
        certificateHasKeys(capabilities.retry, [
            "maxAttempts",
            "statuses",
            "initialBackoffMs",
            "maxBackoffMs",
        ]) &&
        certificateHasKeys(capabilities.usage, ["unit", "interpretation"]) &&
        certificateHasKeys(capabilities.conformance, [
            "mode",
            "inputCoverage",
        ]) &&
        certificateHasKeys(capabilities.readiness, [
            "eligibility",
            "validation",
            "reason",
        ])
    );
};

const validCertificateCapabilityIdentity = (binding: CertificateBinding) => {
    const { capabilities } = binding;
    return (
        validCertificateBindingShape(binding) &&
        validCertificateCapabilityShape(binding) &&
        capabilities.providerId === binding.providerId &&
        capabilities.modelId === binding.modelId &&
        capabilities.modelFamily === "system-one" &&
        capabilities.modelVersion === "unversioned" &&
        capabilities.providerVersion === "user-defined-v1" &&
        capabilities.capabilityVersion ===
            "system-one-custom-capabilities-v1" &&
        (capabilities.readiness.eligibility === "baseline" ||
            capabilities.readiness.eligibility === "experimental-opt-in") &&
        capabilities.readiness.validation === "pending-evidence" &&
        digest(capabilities.supportedQuestionTypes) ===
            digest(["noul", "choice", "score"]) &&
        digest(capabilities.requiredCapabilities) ===
            digest([
                "bounded-transport",
                "question-id-preservation",
                "strict-json-response",
                "typed-answers",
                "usage-accounting",
            ]) &&
        digest(capabilities.modalities) === digest(["text"]) &&
        digest(capabilities.inputFormats) === digest(["text", "json"]) &&
        capabilities.usage.unit === "tokens" &&
        capabilities.usage.interpretation === "reported-counter-not-coverage" &&
        capabilities.conformance.mode === "none" &&
        capabilities.conformance.inputCoverage === "not-proven" &&
        binding.questionIdStrategy === "preserve"
    );
};

const validCertificateRetry = (binding: CertificateBinding) => {
    const { retry, limitations } = binding.capabilities;
    return (
        retry.maxAttempts === 4 &&
        retry.initialBackoffMs === 100 &&
        retry.maxBackoffMs === 1_000 &&
        digest(retry.statuses) === digest(customRetryStatuses) &&
        digest(limitations) ===
            digest([
                "Declared and default limits are local budgets and are not verified against the provider.",
                "Live provider conformance has not been established.",
                "Reported usage does not prove request context coverage.",
            ])
    );
};

const validCertificateBudget = (binding: CertificateBinding) => {
    const { capabilities } = binding;
    return (
        (capabilities.maxQuestions === null ||
            (Number.isSafeInteger(capabilities.maxQuestions) &&
                capabilities.maxQuestions > 0)) &&
        capabilities.maxBodyBytes !== null &&
        Number.isSafeInteger(capabilities.maxBodyBytes) &&
        capabilities.maxBodyBytes > 0 &&
        Number.isSafeInteger(capabilities.maxResponseBytes) &&
        capabilities.maxResponseBytes > 0 &&
        capabilities.maxInputBytes !== null &&
        Number.isSafeInteger(capabilities.maxInputBytes) &&
        capabilities.maxInputBytes > 0 &&
        capabilities.contextWindowTokens !== null &&
        Number.isSafeInteger(capabilities.contextWindowTokens) &&
        capabilities.contextWindowTokens > 0 &&
        Number.isSafeInteger(capabilities.contextSafetyMarginTokens) &&
        capabilities.contextSafetyMarginTokens >= 0 &&
        capabilities.contextSafetyMarginTokens <
            capabilities.contextWindowTokens &&
        capabilities.maxStatePlusLongestQuestionTokens !== undefined &&
        capabilities.maxStatePlusLongestQuestionTokens !== null &&
        Number.isSafeInteger(capabilities.maxStatePlusLongestQuestionTokens) &&
        capabilities.maxStatePlusLongestQuestionTokens > 0 &&
        capabilities.stateQuestionSafetyMarginTokens !== undefined &&
        Number.isSafeInteger(capabilities.stateQuestionSafetyMarginTokens) &&
        capabilities.stateQuestionSafetyMarginTokens >= 0 &&
        capabilities.stateQuestionSafetyMarginTokens <
            capabilities.maxStatePlusLongestQuestionTokens &&
        Number.isSafeInteger(capabilities.timeoutMs) &&
        capabilities.timeoutMs > 0 &&
        capabilities.timeoutMs <= 2_147_483_647
    );
};

const validCertificateCapabilities = (binding: CertificateBinding) =>
    validCertificateCapabilityIdentity(binding) &&
    validCertificateRetry(binding) &&
    validCertificateBudget(binding);

const customDefinitionIssues = (
    binding: CertificateBinding,
    definition: NonNullable<CertificateBinding["definition"]>,
) => {
    const issues = [
        ...(definition.origin === "user-config"
            ? []
            : ["custom provider origin is invalid"]),
        ...(certificateHasKeys(
            definition,
            ["origin", "baseUrl", "headerNames", "definitionHash"],
            ["envKey"],
        )
            ? []
            : ["custom provider definition shape is invalid"]),
        ...(validCertificateBaseUrl(definition.baseUrl)
            ? []
            : ["custom provider base URL is invalid"]),
        ...(validCertificateHeaders(binding)
            ? []
            : ["custom provider header names are invalid"]),
        ...(definition.envKey === undefined ||
        /^[A-Za-z_][A-Za-z0-9_]*$/u.test(definition.envKey)
            ? []
            : ["custom provider credential variable name is invalid"]),
    ];
    return issues;
};

const customIdentityIssues = (binding: CertificateBinding) => [
    ...(/^custom-provider:[a-z][a-z0-9_-]{0,63}$/u.test(binding.providerId) &&
    /^custom-model:[a-z][a-z0-9_-]{0,63}$/u.test(binding.modelId)
        ? []
        : ["custom provider identity namespace is invalid"]),
    ...(validCertificateModelName(binding.requestModel) &&
    validCertificateResponseModel(binding)
        ? []
        : ["custom provider response model rule is invalid"]),
    ...(validCertificateCapabilities(binding)
        ? []
        : ["custom provider capabilities are invalid"]),
];

const customDefinitionHashIssues = (binding: CertificateBinding) => {
    const { definition, ...publicBinding } = binding;
    if (definition === undefined)
        return ["custom provider definition evidence is missing"];
    const { definitionHash, ...publicDefinition } = definition;
    const definitionHashMatches =
        /^[a-f0-9]{64}$/u.test(definitionHash) &&
        digest({ binding: publicBinding, definition: publicDefinition }) ===
            definitionHash;
    return [
        ...(definitionHashMatches
            ? []
            : ["custom provider definition hash differs"]),
    ];
};

/** Independently validates the custom binding embedded in a version 3 certificate. */
const customBindingIssues = (binding: CertificateBinding) => {
    if (binding.definition === undefined)
        return ["custom provider definition evidence is missing"];
    return [
        ...customDefinitionIssues(binding, binding.definition),
        ...customIdentityIssues(binding),
        ...customDefinitionHashIssues(binding),
    ];
};

/** Recorded identities must match the evaluation's own context without a live registry lookup. */
const providerBindingMatches = (
    evaluation: Evaluation,
    context: ContextRecord | undefined,
) =>
    context !== undefined &&
    evaluation.questionState === "answered" &&
    nonblankString(evaluation.evidence.requestedModel) &&
    nonblankString(evaluation.evidence.reportedModel) &&
    (["providerId", "modelId", "capabilityVersion"] as const).every((key) => {
        const value = context.binding[key];
        return nonblankString(value) && evaluation.evidence[key] === value;
    });

const requestHashesMatch = (evaluation: Evaluation, request: RequestRecord) => {
    const hashes = evaluation.evidence.hashes;
    return (
        Object.values(hashes).every(
            (value) =>
                typeof value === "string" && /^[a-f0-9]{64}$/u.test(value),
        ) &&
        digest(hashes) ===
            digest({
                request: request.requestHash,
                state: request.stateHash,
                questions: request.questionSetHash,
            })
    );
};

/** Each evaluation must be an answered, classified result bound to its request. */
const evaluationBindingIssues = (certificate: MeceCertificate) => {
    const obligationById = new Map(
        certificate.obligations.map((obligation) => [
            obligation.id,
            obligation,
        ]),
    );
    const questionById = new Map(
        certificate.questionDefinitions.map((question) => [
            question.id,
            question,
        ]),
    );
    const contextByObligation = new Map(
        certificate.contextPlans.map((context) => [
            context.obligationId,
            context,
        ]),
    );
    const requestById = new Map(
        certificate.requests.map((request) => [request.id, request]),
    );
    return certificate.evaluations.flatMap((evaluation) => {
        const request = requestById.get(evaluation.requestId);
        const obligation = obligationById.get(evaluation.obligationId);
        const context = contextByObligation.get(evaluation.obligationId);
        const question = questionById.get(evaluation.questionId);
        return evaluation.questionState !== "answered" ||
            obligation === undefined ||
            question === undefined ||
            evaluation.questionId !== obligation.questionId ||
            evaluation.evidence.questionHash !== question.hash ||
            !Number.isFinite(evaluation.probability) ||
            evaluation.probability < 0 ||
            evaluation.probability > 1 ||
            evaluation.status !== classify(evaluation.probability) ||
            request === undefined ||
            request.partitionPlanId !== evaluation.partitionPlanId ||
            request.partitionId !== evaluation.partitionId ||
            !request.obligationIds.includes(evaluation.obligationId) ||
            !request.contextPlanIds.includes(evaluation.contextPlanId) ||
            context?.id !== evaluation.contextPlanId ||
            !providerBindingMatches(evaluation, context) ||
            !requestHashesMatch(evaluation, request)
            ? [
                  `evaluation ${evaluation.obligationId} in ${evaluation.partitionId} is invalid or unbound`,
              ]
            : [];
    });
};

const verifyEvaluations = (certificate: MeceCertificate) => {
    const planned = certificate.partitionPlans.flatMap((plan) =>
        plan.obligationIds.flatMap((obligationId) =>
            assignedTo(plan, obligationId).map((partitionId) =>
                pairKey(obligationId, partitionId),
            ),
        ),
    );
    const evaluated = certificate.evaluations.map(
        ({ obligationId, partitionId }) => pairKey(obligationId, partitionId),
    );
    return [
        ...(sameSet(planned, evaluated)
            ? []
            : ["evaluations do not match planned obligation-partition pairs"]),
        ...requestIssues(certificate),
        ...partitionAskIssues(certificate),
        ...evaluationBindingIssues(certificate),
    ];
};

/** One obligation's result must be the maximum over its answered assigned partitions. */
const aggregationResultIssues = (
    certificate: MeceCertificate,
    result: MeceCertificate["aggregation"]["results"][number],
) => {
    const plan = certificate.partitionPlans.find(
        ({ id }) => id === result.partitionPlanId,
    );
    if (plan === undefined)
        return [`aggregation ${result.obligationId} has no plan`];
    const assigned = assignedTo(plan, result.obligationId);
    const assignedPartitions = plan.partitions.filter(({ id }) =>
        assigned.includes(id),
    );
    const answered = assignedPartitions.flatMap((partition) => {
        const evaluation = certificate.evaluations.find(
            (item) =>
                item.obligationId === result.obligationId &&
                item.partitionId === partition.id,
        );
        return evaluation?.questionState === "answered"
            ? [
                  {
                      partitionId: partition.id,
                      requestId: evaluation.requestId,
                      probability: evaluation.probability,
                      status: evaluation.status,
                  },
              ]
            : [];
    });
    const maximum = Math.max(...answered.map((item) => item.probability));
    return answered.length !== assignedPartitions.length ||
        answered.length === 0 ||
        result.probability !== maximum ||
        result.status !== classify(maximum) ||
        result.partitionCount !== answered.length ||
        digest(result.decisivePartitionIds) !==
            digest(
                answered
                    .filter((item) => item.probability === maximum)
                    .map(({ partitionId }) => partitionId),
            ) ||
        digest(answered) !== result.partitionResultsHash
        ? [`aggregation ${result.obligationId} differs`]
        : [];
};

const verifyAggregation = (certificate: MeceCertificate) => {
    const results = certificate.aggregation.results;
    return [
        ...results.flatMap((result) =>
            aggregationResultIssues(certificate, result),
        ),
        ...(digest(results) === certificate.aggregation.hash
            ? []
            : ["aggregation hash differs"]),
    ];
};

const validRuleAnchors = (rule: Rule) =>
    rule.contextAnchors === undefined ||
    ((rule.contextPolicy ?? "whole-context") === "source-partitions" &&
        rule.scope !== "relation" &&
        rule.contextAnchors.length > 0 &&
        rule.contextAnchors.every(
            (anchor) =>
                typeof anchor.path === "string" &&
                anchor.path.trim().length > 0 &&
                Number.isSafeInteger(anchor.startLine) &&
                Number.isSafeInteger(anchor.endLine) &&
                anchor.startLine >= 1 &&
                anchor.endLine >= anchor.startLine,
        ));

/** Every expected rule is classified and its definition bound by the rule manifest. */
const ruleManifestIssues = (certificate: MeceCertificate) => {
    const { hash, ...body } = certificate.ruleManifest;
    const { rules, expectedRuleIds, loadedRuleIds, disabledRules } = body;
    const disabled = rules
        .filter(({ enabled }) => !enabled)
        .map((rule) => ({
            id: rule.id,
            version: rule.version,
            definitionHash: rule.definitionHash,
            exclusionReason: rule.exclusionReason,
        }));
    const checks = [
        [
            digest(body) === hash &&
                hash === certificate.ruleManifestHash &&
                hash === certificate.integrity.ruleManifestHash,
            "rule manifest hash differs",
        ],
        [
            sameSet(
                expectedRuleIds,
                rules.map(({ id }) => id),
            ),
            "rule IDs differ from expected rules",
        ],
        [
            sameSet(
                loadedRuleIds,
                rules.filter(({ enabled }) => enabled).map(({ id }) => id),
            ),
            "loaded rule IDs differ from enabled rules",
        ],
        [
            sameSet(
                disabledRules.map(({ id }) => id),
                disabled.map(({ id }) => id),
            ) && digest(disabledRules) === digest(disabled),
            "disabled rule records differ",
        ],
        [
            rules.every(
                ({ definitionHash, ...definition }) =>
                    digest(definition) === definitionHash,
            ),
            "rule definition hashes differ",
        ],
        [rules.every(validRuleAnchors), "rule context anchors are invalid"],
    ] as const;
    return checks.flatMap(([passes, issue]) => (passes ? [] : [issue]));
};

/** Reconstructs a rule's applicable scopes without trusting recorded obligations. */
const expectedObligationsFor = (
    rule: Rule,
    manifest: SourceManifest,
): readonly Obligation[] => {
    const common = { ruleId: rule.id, questionId: rule.questionId };
    if (rule.scope === "global") {
        const scopeId = manifest.source === "project" ? "project" : "diff";
        return [{ ...common, id: `${scopeId}:${rule.id}`, scopeId }];
    }
    if (rule.scope === "file") {
        if (manifest.actualSources.length === 0)
            throw new Error(
                `File-scoped rule ${rule.id} has no actual sources.`,
            );
        return manifest.actualSources.map(({ path }) => {
            const scopeId = `file:${sha256(path)}`;
            return {
                ...common,
                id: `${scopeId}:${rule.id}`,
                scopeId,
                filePath: path,
            };
        });
    }
    if (rule.scope !== "relation" || rule.dependencyRelations.length === 0)
        throw new Error(
            `Rule ${rule.id} has an unsupported or empty obligation scope.`,
        );
    return rule.dependencyRelations.map(({ id: relationId }) => {
        const scopeId = `relation:${digest({ ruleId: rule.id, relationId })}`;
        return { ...common, id: `${scopeId}:${rule.id}`, scopeId, relationId };
    });
};

/** Stage agreement alone cannot establish that every enabled rule was planned. */
const obligationIssues = (certificate: MeceCertificate) => {
    const expected = certificate.ruleManifest.rules
        .filter(({ enabled }) => enabled)
        .flatMap((rule) =>
            expectedObligationsFor(rule, certificate.snapshotManifest),
        )
        .toSorted((left, right) => compare(left.id, right.id));
    const actual = certificate.obligations.toSorted((left, right) =>
        compare(left.id, right.id),
    );
    return expected.length > 0 &&
        sameSet(
            expected.map(({ id }) => id),
            actual.map(({ id }) => id),
        ) &&
        digest(expected) === digest(actual)
        ? []
        : ["obligations differ from enabled rule scopes"];
};

/** Question definitions must bind their manifest hash and exactly the enabled rule questions. */
const questionManifestIssues = (certificate: MeceCertificate) => [
    ...(digest(certificate.questionDefinitions) ===
        certificate.questionManifestHash &&
    certificate.integrity.questionManifestHash ===
        certificate.questionManifestHash
        ? []
        : ["question manifest hash differs"]),
    ...(sameSet(
        certificate.ruleManifest.rules
            .filter(({ enabled }) => enabled)
            .map(({ questionId }) => questionId),
        certificate.questionDefinitions.map(({ id }) => id),
    )
        ? []
        : ["question definition IDs differ from enabled rule questions"]),
    ...certificate.questionDefinitions.flatMap((question) => {
        const rule = certificate.ruleManifest.rules.find(
            ({ enabled, questionId }) => enabled && questionId === question.id,
        );
        return rule !== undefined &&
            question.parentRule.id === rule.parentRuleId &&
            question.parentRule.version === rule.version
            ? []
            : [`question ${question.id} parent rule binding differs`];
    }),
    ...certificate.questionDefinitions.flatMap((question) =>
        question.version === 1
            ? []
            : [`question ${question.id} version is unsupported`],
    ),
];

const certificateVersionIssues = (certificate: MeceCertificate) => [
    ...(certificate.version === 2 && "binding" in certificate
        ? ["built-in certificate contains custom binding evidence"]
        : []),
    ...(certificate.version === 2 &&
    certificate.contextPlans.some(
        ({ binding }) =>
            binding.providerId.startsWith("custom-provider:") ||
            binding.modelId.startsWith("custom-model:"),
    )
        ? ["custom provider certificate evidence is missing"]
        : []),
    ...(certificate.version === 3
        ? customBindingIssues(certificate.binding)
        : []),
];

const recordValue = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;

const certificateReadinessIssues = (certificate: MeceCertificate) => {
    if (certificate.version !== 3) return [];
    const untrustedCertificate: unknown = certificate;
    const certificateRecord = recordValue(untrustedCertificate);
    const bindingRecord = recordValue(certificateRecord?.["binding"]);
    const capabilitiesRecord = recordValue(bindingRecord?.["capabilities"]);
    const readiness = recordValue(capabilitiesRecord?.["readiness"]);
    const outerReadiness = recordValue(certificateRecord?.["readiness"]);
    if (readiness === undefined || outerReadiness === undefined) {
        return ["custom provider readiness is invalid"];
    }
    const expectedReadiness = {
        ...readiness,
        status:
            readiness["eligibility"] === "experimental-opt-in"
                ? "experimental-opt-in"
                : "pending-evidence",
    };
    return digest(expectedReadiness) === digest(outerReadiness)
        ? []
        : ["custom provider readiness is invalid"];
};

const certificatePlanIdentityIssues = (certificate: MeceCertificate) =>
    certificate.planId !==
        `mece:${digest({
            snapshotHash: certificate.snapshotHash,
            ruleManifestHash: certificate.ruleManifestHash,
            questionManifestHash: certificate.questionManifestHash,
        })}` ||
    certificate.integrity.status !== "verified" ||
    certificate.integrity.planHash !== certificate.planHash ||
    certificate.integrity.snapshotHash !== certificate.snapshotHash ||
    certificate.snapshotHash !== certificate.snapshotManifest.snapshotHash
        ? ["certificate identity bindings differ"]
        : [];

const certificateIdentityIssues = (certificate: MeceCertificate) => [
    ...(certificate.version !== 2 && certificate.version !== 3
        ? ["certificate version is unsupported"]
        : []),
    ...certificateVersionIssues(certificate),
    ...certificateReadinessIssues(certificate),
    ...certificatePlanIdentityIssues(certificate),
];

/** Each lifecycle stage must list exactly the certificate's obligation set. */
const certificateStageIssues = (certificate: MeceCertificate) => {
    const obligations = certificate.obligations.map(({ id }) => id);
    const stages = [
        ["planned", certificate.planned],
        ["evaluated", certificate.evaluated],
        ["aggregated", certificate.aggregated],
        ["aggregation", certificate.aggregation.obligationIds],
        [
            "context plans",
            certificate.contextPlans.map((plan) => plan.obligationId),
        ],
        [
            "partition plans",
            certificate.partitionPlans.flatMap((plan) => plan.obligationIds),
        ],
        ["results", certificate.aggregation.results.map((r) => r.obligationId)],
    ] as const;
    return stages.flatMap(([name, ids]) =>
        sameSet(obligations, ids)
            ? []
            : [`${name} obligations differ from the planned set`],
    );
};

/** The certificate must bind its own hash, identity, and one obligation set at every stage. */
const identityIssues = (certificate: MeceCertificate) => {
    const { certificateHash, ...body } = certificate;
    return [
        ...(digest(body) === certificateHash
            ? []
            : ["certificate hash differs"]),
        ...ruleManifestIssues(certificate),
        ...questionManifestIssues(certificate),
        ...obligationIssues(certificate),
        ...certificateIdentityIssues(certificate),
        ...certificateStageIssues(certificate),
    ];
};

const safeUsageQuantity = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER;

const validUsageAttempt = (attempt: UsageAttempt) => {
    const usage = attempt.usage;
    const known = "input" in usage || "output" in usage;
    const validUsage =
        typeof usage.unit === "string" &&
        usage.unit.trim().length > 0 &&
        (known
            ? sameSet(Object.keys(usage), ["unit", "input", "output"]) &&
              "input" in usage &&
              "output" in usage &&
              safeUsageQuantity(usage.input) &&
              safeUsageQuantity(usage.output)
            : sameSet(Object.keys(usage), ["unit"]) &&
              usage.unit === "unknown");
    return (
        sameSet(Object.keys(attempt), [
            "phase",
            "attempt",
            "retry",
            "outcome",
            "httpStatus",
            "usage",
        ]) &&
        (attempt.phase === "evaluation" || attempt.phase === "conformance") &&
        Number.isSafeInteger(attempt.attempt) &&
        attempt.attempt >= 1 &&
        attempt.retry === attempt.attempt > 1 &&
        (attempt.phase !== "conformance" || attempt.attempt === 1) &&
        ["succeeded", "failed", "unknown"].includes(attempt.outcome) &&
        Number.isSafeInteger(attempt.httpStatus) &&
        (attempt.httpStatus === 0 ||
            (attempt.httpStatus >= 100 && attempt.httpStatus <= 599)) &&
        validUsage
    );
};

/** Groups first, then sums each unit independently of the core's running ledger. */
const usageTotalsFor = (attempts: readonly UsageAttempt[]) => {
    const known = attempts.flatMap(({ usage }) =>
        "input" in usage ? [usage] : [],
    );
    const grouped = Map.groupBy(known, ({ unit }) => unit);
    return Object.fromEntries(
        Array.from(grouped, ([unit, entries]) => {
            const input = entries.reduce((sum, usage) => sum + usage.input, 0);
            const output = entries.reduce(
                (sum, usage) => sum + usage.output,
                0,
            );
            if (!safeUsageQuantity(input) || !safeUsageQuantity(output))
                throw new Error("Usage total exceeds the safe numeric range.");
            return [unit, { input, output }] as const;
        }),
    );
};

const usageSummaryFor = (attempts: readonly UsageAttempt[]) => {
    const evaluation = attempts.filter(({ phase }) => phase === "evaluation");
    const conformance = attempts.filter(({ phase }) => phase === "conformance");
    const retries = attempts.filter(({ retry }) => retry);
    const failed = attempts.filter(({ outcome }) => outcome === "failed");
    return {
        evaluationAttempts: evaluation.length,
        conformanceAttempts: conformance.length,
        retryAttempts: retries.length,
        failedAttempts: failed.length,
        unknownAttempts: attempts.filter(({ outcome }) => outcome === "unknown")
            .length,
        unknownUsageAttempts: attempts.filter(
            ({ usage }) => !("input" in usage),
        ).length,
        totalsByUnit: usageTotalsFor(attempts),
        totalsByPhase: {
            evaluation: usageTotalsFor(evaluation),
            conformance: usageTotalsFor(conformance),
        },
        retryUsageByUnit: usageTotalsFor(retries),
        failedUsageByUnit: usageTotalsFor(failed),
    };
};

const completeUsageSequence = (attempts: readonly UsageAttempt[]) =>
    attempts.length > 0 &&
    attempts.every(
        ({ attempt, outcome }, index) =>
            attempt === index + 1 &&
            (outcome === "succeeded") === (index === attempts.length - 1),
    );

const requestUsageIssues = (
    requests: MeceCertificate["requests"],
    evaluations: readonly Evaluation[],
) => {
    const evaluationsByRequest = Map.groupBy(
        evaluations,
        ({ requestId }) => requestId,
    );
    for (const request of requests) {
        const identities = request.usage.map(
            ({ phase, attempt }) => `${phase}:${attempt}`,
        );
        if (new Set(identities).size !== identities.length)
            return ["request usage attempt identities are duplicated"];
        if (request.usage.some(({ phase }) => phase !== "evaluation"))
            return ["request usage contains non-evaluation attempts"];
        const boundEvaluations = evaluationsByRequest.get(request.id) ?? [];
        if (
            boundEvaluations.some(
                ({ evidence }) =>
                    digest(evidence.usage) !== digest(request.usage),
            )
        )
            return ["request usage differs from evaluation usage"];
        if (!completeUsageSequence(request.usage))
            return ["request usage sequence is incomplete"];
    }
    return [];
};

/** Binds every usage copy and independently re-derives counts and per-unit totals. */
const usageIssues = (certificate: MeceCertificate) => {
    const bindingIssues = requestUsageIssues(
        certificate.requests,
        certificate.evaluations,
    );
    if (bindingIssues.length > 0) return bindingIssues;
    const attempts = certificate.requests.flatMap(({ usage }) => usage);
    if (digest(attempts) !== digest(certificate.usage.attempts))
        return ["certificate usage attempts differ from request usage"];
    if (!attempts.every(validUsageAttempt)) return ["usage attempt is invalid"];
    try {
        return digest(usageSummaryFor(attempts)) ===
            digest(certificate.usage.summary)
            ? []
            : ["usage summary differs from its attempt ledger"];
    } catch {
        return ["usage totals are invalid"];
    }
};

const summaryOf = (certificate: MeceCertificate): CertificateSummary => {
    const edges = certificate.partitionPlans.flatMap(
        ({ dependencies }) => dependencies.edges,
    );
    return {
        planId: certificate.planId,
        planHash: certificate.planHash,
        snapshotHash: certificate.snapshotHash,
        certificateHash: certificate.certificateHash,
        sources: certificate.snapshotManifest.actualSources.length,
        sourceBytes: certificate.snapshotManifest.actualSources.reduce(
            (total, { byteLength }) => total + byteLength,
            0,
        ),
        obligations: certificate.obligations.length,
        partitionPlans: certificate.partitionPlans.length,
        partitions: certificate.partitionPlans.reduce(
            (total, { partitions }) => total + partitions.length,
            0,
        ),
        requests: certificate.requests.length,
        evaluations: certificate.evaluations.length,
        splitDependencies: edges.filter(({ colocated }) => !colocated).length,
        dependencies: edges.length,
        readiness: certificate.readiness.status,
    };
};

const verifyCertificate = (
    certificate: MeceCertificate,
    readSource: SourceReader,
) => {
    const sources = verifySources(certificate, readSource);
    return {
        issues: [
            ...identityIssues(certificate),
            ...sources.issues,
            ...contextIssues(certificate),
            ...certificate.partitionPlans.flatMap((plan) =>
                verifyPartitionPlan(certificate, plan, sources.bytesById),
            ),
            ...verifyEvaluations(certificate),
            ...usageIssues(certificate),
            ...verifyAggregation(certificate),
        ],
        summary: summaryOf(certificate),
    };
};

/**
 * Verifies a parsed certificate bundle against source bytes from a checkout.
 * @param bundle Parsed bundle JSON; its shape is validated before use.
 * @param readSource Returns a snapshot file's current bytes, absence, or read failure.
 */
export const verifyCertificateBundle = (
    bundle: unknown,
    readSource: SourceReader,
): BundleVerification => {
    if (
        typeof bundle !== "object" ||
        bundle === null ||
        !("version" in bundle) ||
        bundle.version !== 1 ||
        !("kind" in bundle) ||
        bundle.kind !== "noulint-mece-certificates" ||
        !("certificates" in bundle) ||
        !("bundleHash" in bundle) ||
        !Array.isArray(bundle.certificates) ||
        bundle.certificates.length === 0
    )
        return { status: "failed", issues: ["bundle shape is invalid"] };
    const { bundleHash, ...body } = bundle;
    const verified = (bundle.certificates as MeceCertificate[]).map(
        (certificate) => {
            try {
                return verifyCertificate(certificate, readSource);
            } catch (error) {
                return {
                    issues: [
                        `certificate structure is invalid: ${error instanceof Error ? error.message : "unknown"}`,
                    ],
                };
            }
        },
    );
    const issues = [
        ...(digest(body) === bundleHash ? [] : ["bundle hash differs"]),
        ...verified.flatMap((result) => result.issues),
    ];
    return issues.length === 0
        ? {
              status: "verified",
              certificates: verified.flatMap((result) =>
                  "summary" in result ? [result.summary] : [],
              ),
          }
        : { status: "failed", issues };
};
