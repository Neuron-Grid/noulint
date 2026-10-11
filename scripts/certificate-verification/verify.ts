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

type SourceReader = (path: string) => Uint8Array | undefined;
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

const verifySources = (
    certificate: MeceCertificate,
    readSource: SourceReader,
    issues: string[],
) => {
    const bytesById = new Map<string, Uint8Array>();
    for (const source of certificate.snapshotManifest.actualSources) {
        const bytes = readSource(source.path);
        if (bytes === undefined) {
            issues.push(`source is missing: ${source.path}`);
            continue;
        }
        if (
            bytes.byteLength !== source.byteLength ||
            sha256(bytes) !== source.contentHash
        ) {
            issues.push(`source differs from the certificate: ${source.path}`);
            continue;
        }
        bytesById.set(source.id, bytes);
    }
    return bytesById;
};

const verifyPartitionPlan = (
    certificate: MeceCertificate,
    plan: ContextPartitionPlan,
    bytesById: ReadonlyMap<string, Uint8Array>,
    issues: string[],
) => {
    const label = `partition plan ${plan.id}`;
    const { id, ...body } = plan;
    if (id !== `partition-plan:${digest(body)}`)
        issues.push(`${label} ID does not bind its contents`);
    const ranges = new Map<string, [number, number][]>();
    plan.partitions.forEach((partition: Partition, index) => {
        if (partition.index !== index)
            issues.push(`${label} partition ${index} is out of order`);
        for (const chunk of partition.chunks) {
            const covered = plan.coverage.find(
                ({ sourceId }) => sourceId === chunk.sourceId,
            );
            if (covered === undefined) {
                issues.push(`${label} has an unknown chunk ${chunk.id}`);
                continue;
            }
            if (
                chunk.byteLength !== chunk.endByte - chunk.startByte ||
                chunk.id !==
                    `${chunk.sourceId}:${chunk.startByte}-${chunk.endByte}`
            )
                issues.push(`${label} chunk ${chunk.id} has an invalid range`);
            const bytes = bytesById.get(chunk.sourceId);
            if (bytes !== undefined) {
                const slice = bytes.subarray(chunk.startByte, chunk.endByte);
                if (
                    slice.byteLength !== chunk.byteLength ||
                    sha256(slice) !== chunk.contentHash
                )
                    issues.push(`${label} chunk ${chunk.id} hash differs`);
                if (
                    chunk.byteLength > 0 &&
                    lineOf(bytes, chunk.startByte) !== chunk.startLine
                )
                    issues.push(`${label} chunk ${chunk.id} line differs`);
            } else if (
                chunk.sourceId === "diff" &&
                (chunk.contentHash !==
                    certificate.snapshotManifest.diff?.contentHash ||
                    chunk.startByte !== 0)
            ) {
                issues.push(`${label} diff chunk is not the whole diff`);
            }
            if (covered.mode === "partitioned") {
                ranges.set(chunk.sourceId, [
                    ...(ranges.get(chunk.sourceId) ?? []),
                    [chunk.startByte, chunk.endByte],
                ]);
            }
        }
    });
    for (const covered of plan.coverage) {
        if (covered.mode === "pinned") {
            const whole = plan.partitions.every(({ chunks }) =>
                chunks.some(
                    (chunk) =>
                        chunk.sourceId === covered.sourceId &&
                        chunk.startByte === 0 &&
                        chunk.endByte === covered.byteLength,
                ),
            );
            if (!whole)
                issues.push(`${label} pinned ${covered.sourceId} is not whole`);
            continue;
        }
        const ordered = (ranges.get(covered.sourceId) ?? []).toSorted(
            (left, right) => left[0] - right[0],
        );
        let cursor = 0;
        for (const [start, end] of ordered) {
            if (start !== cursor)
                issues.push(
                    `${label} ${start > cursor ? "gap" : "overlap"} in ${covered.sourceId} at byte ${cursor}`,
                );
            cursor = Math.max(cursor, end);
        }
        if (
            cursor !== covered.byteLength ||
            ordered.length === 0 ||
            (covered.byteLength === 0 && ordered.length !== 1)
        )
            issues.push(`${label} does not cover ${covered.sourceId}`);
    }
    for (const edge of plan.dependencies.edges) {
        const holding = (path: string) =>
            new Set(
                plan.partitions.flatMap(({ chunks }, index) =>
                    chunks.some((chunk) => chunk.path === path) ? [index] : [],
                ),
            );
        const from = holding(edge.from);
        const colocated = [...holding(edge.to)].some((index) =>
            from.has(index),
        );
        if (colocated !== edge.colocated)
            issues.push(
                `${label} dependency ${edge.from} -> ${edge.to} co-location differs`,
            );
    }
    if (
        plan.dependencies.splitCount !==
        plan.dependencies.edges.filter(({ colocated }) => !colocated).length
    )
        issues.push(`${label} split dependency count differs`);
};

const verifyEvaluations = (certificate: MeceCertificate, issues: string[]) => {
    const plans = certificate.partitionPlans;
    const planned = plans.flatMap((plan) =>
        plan.obligationIds.flatMap((obligationId) =>
            assignedTo(plan, obligationId).map((partitionId) =>
                pairKey(obligationId, partitionId),
            ),
        ),
    );
    const evaluated = certificate.evaluations.map(
        ({ obligationId, partitionId }) => pairKey(obligationId, partitionId),
    );
    if (!sameSet(planned, evaluated))
        issues.push(
            "evaluations do not match planned obligation-partition pairs",
        );
    const requestById = new Map(
        certificate.requests.map((request) => [request.id, request]),
    );
    const partitionById = new Map(
        plans.flatMap((plan) =>
            plan.partitions.map((partition) => [
                partition.id,
                { plan, partition },
            ]),
        ),
    );
    const asked = new Map<string, string[]>();
    for (const request of certificate.requests) {
        const located = partitionById.get(request.partitionId);
        if (
            located === undefined ||
            located.plan.id !== request.partitionPlanId ||
            located.partition.stateHash !== request.stateHash
        )
            issues.push(`request ${request.id} is not bound to its partition`);
        asked.set(request.partitionId, [
            ...(asked.get(request.partitionId) ?? []),
            ...request.obligationIds,
        ]);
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
        if (digest(answers) !== request.responseHash)
            issues.push(`request ${request.id} response hash differs`);
    }
    for (const [partitionId, { plan }] of partitionById) {
        const expected = plan.obligationIds.filter((obligationId) =>
            assignedTo(plan, obligationId).includes(partitionId),
        );
        if (!sameSet(expected, asked.get(partitionId) ?? []))
            issues.push(
                `partition ${partitionId} does not ask its obligations once`,
            );
    }
    for (const evaluation of certificate.evaluations) {
        const request = requestById.get(evaluation.requestId);
        if (
            evaluation.questionState !== "answered" ||
            evaluation.status !== classify(evaluation.probability) ||
            request === undefined ||
            request.partitionId !== evaluation.partitionId ||
            !request.obligationIds.includes(evaluation.obligationId) ||
            evaluation.evidence.hashes.request !== request.requestHash
        ) {
            issues.push(
                `evaluation ${evaluation.obligationId} in ${evaluation.partitionId} is invalid or unbound`,
            );
        }
    }
};

const verifyAggregation = (certificate: MeceCertificate, issues: string[]) => {
    const results = certificate.aggregation.results;
    for (const result of results) {
        const plan = certificate.partitionPlans.find(
            ({ id }) => id === result.partitionPlanId,
        );
        if (plan === undefined) {
            issues.push(`aggregation ${result.obligationId} has no plan`);
            continue;
        }
        const assigned = assignedTo(plan, result.obligationId);
        const perPartition = plan.partitions
            .filter(({ id }) => assigned.includes(id))
            .map((partition) => {
                const evaluation = certificate.evaluations.find(
                    (item) =>
                        item.obligationId === result.obligationId &&
                        item.partitionId === partition.id,
                );
                return evaluation?.questionState === "answered"
                    ? {
                          partitionId: partition.id,
                          requestId: evaluation.requestId,
                          probability: evaluation.probability,
                          status: evaluation.status,
                      }
                    : undefined;
            });
        const answered = perPartition.flatMap((item) =>
            item === undefined ? [] : [item],
        );
        const maximum = Math.max(...answered.map((item) => item.probability));
        if (
            answered.length !== perPartition.length ||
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
        ) {
            issues.push(`aggregation ${result.obligationId} differs`);
        }
    }
    if (digest(results) !== certificate.aggregation.hash)
        issues.push("aggregation hash differs");
};

const verifyCertificate = (
    certificate: MeceCertificate,
    readSource: SourceReader,
    issues: string[],
): CertificateSummary => {
    const { certificateHash, ...body } = certificate;
    if (digest(body) !== certificateHash)
        issues.push("certificate hash differs");
    if (
        certificate.version !== 2 ||
        certificate.integrity.status !== "verified" ||
        certificate.integrity.planHash !== certificate.planHash ||
        certificate.integrity.snapshotHash !== certificate.snapshotHash ||
        certificate.snapshotHash !== certificate.snapshotManifest.snapshotHash
    )
        issues.push("certificate identity bindings differ");
    const obligations = certificate.obligations.map(({ id }) => id);
    for (const [name, ids] of [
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
    ] as const) {
        if (!sameSet(obligations, ids))
            issues.push(`${name} obligations differ from the planned set`);
    }
    const bytesById = verifySources(certificate, readSource, issues);
    for (const plan of certificate.partitionPlans)
        verifyPartitionPlan(certificate, plan, bytesById, issues);
    verifyEvaluations(certificate, issues);
    verifyAggregation(certificate, issues);
    const edges = certificate.partitionPlans.flatMap(
        ({ dependencies }) => dependencies.edges,
    );
    return {
        planId: certificate.planId,
        planHash: certificate.planHash,
        snapshotHash: certificate.snapshotHash,
        certificateHash,
        sources: certificate.snapshotManifest.actualSources.length,
        sourceBytes: certificate.snapshotManifest.actualSources.reduce(
            (total, { byteLength }) => total + byteLength,
            0,
        ),
        obligations: obligations.length,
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
    const issues: string[] = [];
    if (digest(body) !== bundleHash) issues.push("bundle hash differs");
    const summaries: CertificateSummary[] = [];
    for (const certificate of bundle.certificates as MeceCertificate[]) {
        try {
            summaries.push(verifyCertificate(certificate, readSource, issues));
        } catch (error) {
            issues.push(
                `certificate structure is invalid: ${error instanceof Error ? error.message : "unknown"}`,
            );
        }
    }
    return issues.length === 0
        ? { status: "verified", certificates: summaries }
        : { status: "failed", issues };
};
