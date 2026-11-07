import type { MeceCertificate } from "@/src/audit/mece.ts";

const partitionCount = (plans: MeceCertificate["partitionPlans"]) =>
    plans.reduce((total, { partitions }) => total + partitions.length, 0);

/** Describes how partition-local context covered the sources, or nothing for whole-context audits. */
const partitioningLine = (certificate: MeceCertificate) => {
    const partitionLocal = certificate.partitionPlans.filter(
        ({ evaluationScope }) => evaluationScope === "partition-local",
    );
    if (partitionLocal.length === 0) return [];
    const sources = new Set(
        partitionLocal.flatMap(({ coverage }) =>
            coverage.map(({ sourceId }) => sourceId),
        ),
    );
    const dependencies = partitionLocal.flatMap(
        ({ dependencies: recorded }) => recorded.edges,
    );
    const split = dependencies.filter(({ colocated }) => !colocated).length;
    return [
        "Evaluation scope: partition-local. Results aggregate the supplied parts; cross-partition semantic completeness is not proven, including relationships outside the detected module dependencies.",
        `Context partitioning: ${partitionCount(partitionLocal)} partition(s) cover all ${sources.size} source(s) byte-for-byte; each obligation takes its maximum partition result. ${split} of ${dependencies.length} detected module dependencies span partitions and are not evaluated together; the certificate lists them.`,
    ];
};

/** Summarizes a verified certificate's identity, scale, and readiness for the audit log. */
export const auditSummaryLines = (certificate: MeceCertificate) => {
    const isPartitionLocal = certificate.partitionPlans.some(
        ({ evaluationScope }) => evaluationScope === "partition-local",
    );
    // Whole-context audits keep their original one-line summary.
    const partitionSummary = isPartitionLocal
        ? `; partitions=${partitionCount(certificate.partitionPlans)}; requests=${certificate.requests.length}`
        : "";
    return [
        `Audit integrity: verified; plan=${certificate.planId}; certificate=${certificate.certificateHash}; obligations=${certificate.obligations.length}${partitionSummary}; readiness=${certificate.readiness.status}`,
        ...partitioningLine(certificate),
    ];
};
