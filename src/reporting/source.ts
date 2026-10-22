import type { ReviewInput } from "@/src/audit/input.ts";
import type { ReviewReportLine } from "@/src/reporting/model.ts";

/** Lines describing source paths omitted by the configured audit policy. */
export const sourceReportLines = (input: ReviewInput): ReviewReportLine[] => [
    ...(input.configuredExclusions ?? []).map(({ path, detail }) => ({
        channel: "log" as const,
        message: `SKIP configured source: ${JSON.stringify(path)} (${detail})`,
    })),
    ...input.skippedSensitive.map((path) => ({
        channel: "warn" as const,
        message: `SKIP source context for sensitive path: ${path}`,
    })),
    ...input.skippedGenerated.map((path) => ({
        channel: "warn" as const,
        message: `SKIP source context for generated/binary/dependency metadata: ${path}`,
    })),
];

/** The notice for an empty target, or null when the source contains review work. */
export const emptyTargetNotice = (input: ReviewInput) => {
    if (input.changedPaths.length === 0) return input.labels.noChanges;
    return input.source === "project" && input.reviewablePaths.length === 0
        ? input.labels.noReviewableChanges
        : null;
};
