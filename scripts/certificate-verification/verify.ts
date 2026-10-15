import { createHash } from "node:crypto";
import type {
    ContextPartitionPlan,
    MeceCertificate,
} from "../../src/review/mece.ts";

/**
 * Independent offline verification of a published certificate bundle.
 * It re-implements canonical hashing and every coverage, binding, and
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
type Partition = ContextPartitionPlan["partitions"][number];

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
    right.every((value) => left.includes(value));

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

/** Reads each actual source; a missing or changed source is an issue and has no bytes. */
const verifySources = (
    certificate: MeceCertificate,
    readSource: SourceReader,
) => {
    const read = certificate.snapshotManifest.actualSources.map((source) =>
        sourceRead(source, readSource(source.path)),
    );
    return {
        issues: read.flatMap((item) =>
            item.kind === "issue" ? [item.issue] : [],
        ),
        bytesById: new Map(
            read.flatMap((item) =>
                item.kind === "read" ? [[item.id, item.bytes] as const] : [],
            ),
        ),
    };
};

/** A chunk must be a known, well-formed range whose bytes and first line match its source. */
type ChunkVerificationContext = Readonly<{
    certificate: MeceCertificate;
    label: string;
    plan: ContextPartitionPlan;
    bytesById: ReadonlyMap<string, Uint8Array>;
}>;

const chunkRangeIssues = (label: string, chunk: Chunk) =>
    chunk.byteLength === chunk.endByte - chunk.startByte &&
    chunk.id === `${chunk.sourceId}:${chunk.startByte}-${chunk.endByte}`
        ? []
        : [`${label} chunk ${chunk.id} has an invalid range`];

const chunkIssues = (chunk: Chunk, context: ChunkVerificationContext) => {
    const { certificate, label, plan, bytesById } = context;
    if (!plan.coverage.some(({ sourceId }) => sourceId === chunk.sourceId))
        return [`${label} has an unknown chunk ${chunk.id}`];
    const rangeIssues = chunkRangeIssues(label, chunk);
    const bytes = bytesById.get(chunk.sourceId);
    if (bytes === undefined) {
        const wholeDiff =
            chunk.sourceId !== "diff" ||
            (chunk.contentHash ===
                certificate.snapshotManifest.diff?.contentHash &&
                chunk.startByte === 0);
        return wholeDiff
            ? rangeIssues
            : [...rangeIssues, `${label} diff chunk is not the whole diff`];
    }
    const slice = bytes.subarray(chunk.startByte, chunk.endByte);
    return [
        ...rangeIssues,
        ...(slice.byteLength !== chunk.byteLength ||
        sha256(slice) !== chunk.contentHash
            ? [`${label} chunk ${chunk.id} hash differs`]
            : []),
        ...(chunk.byteLength > 0 &&
        lineOf(bytes, chunk.startByte) !== chunk.startLine
            ? [`${label} chunk ${chunk.id} line differs`]
            : []),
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
    return [
        ...(id === `partition-plan:${digest(body)}`
            ? []
            : [`${label} ID does not bind its contents`]),
        ...plan.partitions.flatMap((partition: Partition, index) => [
            ...(partition.index === index
                ? []
                : [`${label} partition ${index} is out of order`]),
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

/** Each request must be bound to its partition state and hash exactly its answers. */
const requestIssues = (certificate: MeceCertificate) => {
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
        const answers = certificate.evaluations
            .filter(({ requestId }) => requestId === request.id)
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
            ...(located === undefined ||
            located.plan.id !== request.partitionPlanId ||
            located.partition.stateHash !== request.stateHash
                ? [`request ${request.id} is not bound to its partition`]
                : []),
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

/** Each evaluation must be an answered, classified result bound to its request. */
const evaluationBindingIssues = (certificate: MeceCertificate) => {
    const requestById = new Map(
        certificate.requests.map((request) => [request.id, request]),
    );
    return certificate.evaluations.flatMap((evaluation) => {
        const request = requestById.get(evaluation.requestId);
        return evaluation.questionState !== "answered" ||
            evaluation.status !== classify(evaluation.probability) ||
            request === undefined ||
            request.partitionId !== evaluation.partitionId ||
            !request.obligationIds.includes(evaluation.obligationId) ||
            evaluation.evidence.hashes.request !== request.requestHash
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

/** The certificate must bind its own hash, identity, and one obligation set at every stage. */
const identityIssues = (certificate: MeceCertificate) => {
    const { certificateHash, ...body } = certificate;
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
    return [
        ...(digest(body) === certificateHash
            ? []
            : ["certificate hash differs"]),
        ...(certificate.version !== 2 ||
        certificate.integrity.status !== "verified" ||
        certificate.integrity.planHash !== certificate.planHash ||
        certificate.integrity.snapshotHash !== certificate.snapshotHash ||
        certificate.snapshotHash !== certificate.snapshotManifest.snapshotHash
            ? ["certificate identity bindings differ"]
            : []),
        ...stages.flatMap(([name, ids]) =>
            sameSet(obligations, ids)
                ? []
                : [`${name} obligations differ from the planned set`],
        ),
    ];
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
            ...certificate.partitionPlans.flatMap((plan) =>
                verifyPartitionPlan(certificate, plan, sources.bytesById),
            ),
            ...verifyEvaluations(certificate),
            ...verifyAggregation(certificate),
        ],
        summary: summaryOf(certificate),
    };
};

/**
 * Verifies a parsed certificate bundle against source bytes from a checkout.
 * @param bundle Parsed bundle JSON; its shape is validated before use.
 * @param readSource Returns a snapshot file's current bytes, or undefined.
 */
export const verifyCertificateBundle = (
    bundle: unknown,
    readSource: SourceReader,
): BundleVerification => {
    if (
        typeof bundle !== "object" ||
        bundle === null ||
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
