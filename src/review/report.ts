import { analyzeReviewResult } from "@/src/review/analysis.ts";
import { reviewUsageForResult, totalReviewUsage } from "@/src/review/usage.ts";
import type { ReviewRow } from "@/src/type/review/analysis.ts";
import type {
    ReviewDetailResult,
    ReviewDetailSelection,
    ReviewDetailTarget,
    ReviewLocation,
} from "@/src/type/review/details.ts";
import type { ReviewOutcome } from "@/src/type/review/outcome.ts";
import type {
    PartitionCounts,
    ReviewReport,
    ReviewReportLine,
} from "@/src/type/review/report.ts";
import type {
    ReviewResult,
    ReviewUsageBreakdown,
    ReviewUsageTotals,
} from "@/src/type/review/result.ts";

export type { ReviewOutputChannel } from "@/src/type/review/analysis.ts";
export type {
    PartitionCounts,
    ReviewReport,
    ReviewReportLine,
} from "@/src/type/review/report.ts";

const formatReviewRow = (row: ReviewRow) => ({
    channel: row.channel,
    message: `${row.status.padEnd(10)}${row.rule}: ${row.probability.toFixed(3)}`,
});

const formatUsageTotals = (usage: ReviewUsageTotals) =>
    `known usage requests=${usage.requests}, known input=${usage.input_tokens}, known output=${usage.output_tokens} tokens; unknown usage requests=${usage.unknownUsageRequests ?? 0}`;

/** Builds request and token usage lines for a review or its aggregate. */
export const buildReviewUsageLines = (
    usage: ReviewUsageBreakdown,
    scope: "review" | "overall" = "review",
) => {
    const total = totalReviewUsage(usage);
    const labels =
        scope === "overall"
            ? {
                  evaluation: "Overall evaluation usage",
                  integrity: "Overall integrity/conformance usage",
                  total: "Overall total provider usage",
              }
            : {
                  evaluation: "Evaluation usage",
                  integrity: "Integrity/conformance usage",
                  total: "Total provider usage",
              };
    return [
        {
            channel: "log",
            message: `${labels.evaluation}: ${formatUsageTotals(usage.evaluation)}`,
        },
        {
            channel: "log",
            message: `${labels.integrity}: ${formatUsageTotals(usage.integrity)}`,
        },
        {
            channel: "log",
            message: `${labels.total}: ${formatUsageTotals(total)}`,
        },
    ] satisfies ReviewReportLine[];
};

const formatReviewSummary = (result: ReviewResult) =>
    [
        { channel: "log", message: `Model: ${result.model}` },
        ...buildReviewUsageLines(reviewUsageForResult(result)),
    ] satisfies ReviewReportLine[];

export const buildReviewReport = (result: ReviewResult) => {
    const analysis = analyzeReviewResult(result);

    return {
        lines: [
            ...analysis.rows.map(formatReviewRow),
            ...formatReviewSummary(result),
        ],
        outcome: analysis.outcome,
    } satisfies ReviewReport;
};

export const buildPartitionReport = ({
    completed,
    incomplete,
    blocked,
}: PartitionCounts) => {
    const status = incomplete > 0 ? "ERROR" : blocked > 0 ? "BLOCK" : "PASS";
    const summary = `Partitioned project review: ${status}; ${completed} completed, ${incomplete} incomplete, ${blocked} BLOCK partition(s).`;
    const outcome: ReviewOutcome =
        incomplete > 0
            ? { status: "ERROR", exitCode: 2, message: summary }
            : blocked > 0
              ? { status: "BLOCK", exitCode: 1 }
              : { status: "PASS", exitCode: 0 };

    return {
        lines: [{ channel: "log", message: summary }],
        outcome,
    } satisfies ReviewReport;
};

const formatDetailScope = (target: ReviewDetailTarget) => {
    const { index, input, partitioned } = target.scope;
    const lines: ReviewReportLine[] = [
        {
            channel: "log",
            message: `Scope: ${input.source}${partitioned ? ` (partition ${index})` : ""}`,
        },
    ];

    if (partitioned) {
        lines.push({
            channel: "warn",
            message: "Warning: Relationships across partitions are omitted.",
        });
    }

    return lines;
};

const formatLocationBasis = (
    source: ReviewDetailTarget["scope"]["input"]["source"],
    side: ReviewLocation["side"],
) => {
    if (side === "project") {
        return "project source";
    }

    switch (source) {
        case "diff":
        case "working-tree":
            return side === "old" ? "old index" : "new working tree";
        case "project":
            return "project source";
        case "staged":
            return side === "old" ? "old HEAD" : "new index";
    }
};

const formatLocation = (target: ReviewDetailTarget, location: ReviewLocation) =>
    ({
        channel: "log",
        message: `Related candidate: ${JSON.stringify(location.path)}:${location.startLine}-${location.endLine} (${formatLocationBasis(target.scope.input.source, location.side)})`,
    }) satisfies ReviewReportLine;

const formatLocalResult = (
    target: ReviewDetailTarget,
    localResult: ReviewDetailResult["locations"][number],
) =>
    [
        ...localResult.candidate.locations.map((location) =>
            formatLocation(target, location),
        ),
        {
            channel: "log",
            message: `  Local result: ${localResult.status}; p=${localResult.probability.toFixed(3)}`,
        },
    ] satisfies ReviewReportLine[];

const formatDetailStatus = (
    detail: ReviewDetailResult,
    hasRelatedLocations: boolean,
) => {
    const lines: ReviewReportLine[] = [];

    if (
        detail.unsupported &&
        (hasRelatedLocations || detail.status === "error")
    ) {
        lines.push({
            channel: "warn",
            message:
                "Warning: Partial location coverage; some review input is unsupported.",
        });
    }

    switch (detail.status) {
        case "located":
            break;
        case "unlocated":
            lines.push({
                channel: "warn",
                message: "Location status: no related location was identified.",
            });
            break;
        case "unsupported":
            if (!hasRelatedLocations) {
                lines.push({
                    channel: "warn",
                    message:
                        "Location status: unsupported input; no related location was identified.",
                });
            } else if (!detail.unsupported) {
                lines.push({
                    channel: "warn",
                    message:
                        "Location status: some input does not support location reporting.",
                });
            }
            break;
        case "error":
            lines.push({
                channel: "error",
                message:
                    "Local detail API failed; raw error details are omitted.",
            });
            break;
    }

    return lines;
};

const formatDetail = (
    detail: ReviewDetailResult,
    index: number,
    total: number,
) => {
    const { target, question } = detail;
    const locations = detail.locations.filter(
        (location) => location.status !== "PASS",
    );
    const hasRelatedLocations = locations.length > 0;

    return [
        { channel: "log", message: `DETAIL ${index + 1}/${total}` },
        {
            channel: target.row.channel,
            message: `Original: ${target.row.status} ${target.row.rule}; p=${target.row.probability.toFixed(3)}`,
        },
        ...formatDetailScope(target),
        { channel: "log", message: `Question: ${question}` },
        ...formatDetailStatus(detail, hasRelatedLocations),
        ...locations.flatMap((location) => formatLocalResult(target, location)),
    ] satisfies ReviewReportLine[];
};

/**
 * Builds display lines for selected review details without deriving a gate outcome.
 * The original question and non-PASS local findings are preserved as report text.
 * @param results Detail results to include, in display order.
 * @param selection The selected targets and counts for the summary line.
 * @example
 * const lines = buildDetailReport(results, selection);
 */
export const buildDetailReport = (
    results: readonly ReviewDetailResult[],
    selection: ReviewDetailSelection,
) => {
    const total = selection.targets.length;
    const lines = results.flatMap((result, index) =>
        formatDetail(result, index, total),
    );

    lines.push({
        channel: "log",
        message: `Details: ${selection.targets.length} selected / ${selection.eligible} eligible; ${selection.omitted} omitted by count.`,
    });

    return lines;
};
