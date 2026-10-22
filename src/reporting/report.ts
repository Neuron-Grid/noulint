import type { ReviewLocation } from "@/src/audit/details/model.ts";
import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import { reviewUsageForResult, totalReviewUsage } from "@/src/audit/usage.ts";
import type {
    ReviewUsageBreakdown,
    ReviewUsageTotals,
} from "@/src/audit/usage-model.ts";
import { analyzeReviewResult } from "@/src/reporting/analysis.ts";
import type {
    ReviewDetailResult,
    ReviewDetailSelection,
    ReviewDetailTarget,
} from "@/src/reporting/detail-model.ts";
import type { ReviewReport, ReviewReportLine } from "@/src/reporting/model.ts";
import type { ReviewRow } from "@/src/reporting/row.ts";

export type { ReviewReport, ReviewReportLine } from "@/src/reporting/model.ts";
export type { ReviewOutputChannel } from "@/src/reporting/row.ts";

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

const formatDetailScope = (target: ReviewDetailTarget) => {
    const { index, input, partitioned } = target.scope;
    return [
        {
            channel: "log",
            message: `Scope: ${input.source}${partitioned ? ` (partition ${index})` : ""}`,
        },
        ...(partitioned
            ? [
                  {
                      channel: "warn" as const,
                      message:
                          "Warning: Relationships across partitions are omitted.",
                  },
              ]
            : []),
    ] satisfies ReviewReportLine[];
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

/** The location status line for a detail's outcome, if that outcome needs one. */
const locationStatusLines = (
    detail: ReviewDetailResult,
    hasRelatedLocations: boolean,
): ReviewReportLine[] => {
    switch (detail.status) {
        case "located":
            return [];
        case "unlocated":
            return [
                {
                    channel: "warn",
                    message:
                        "Location status: no related location was identified.",
                },
            ];
        case "unsupported":
            if (!hasRelatedLocations)
                return [
                    {
                        channel: "warn",
                        message:
                            "Location status: unsupported input; no related location was identified.",
                    },
                ];
            return detail.unsupported
                ? []
                : [
                      {
                          channel: "warn",
                          message:
                              "Location status: some input does not support location reporting.",
                      },
                  ];
        case "error":
            return [
                {
                    channel: "error",
                    message:
                        "Local detail API failed; raw error details are omitted.",
                },
            ];
    }
};

const formatDetailStatus = (
    detail: ReviewDetailResult,
    hasRelatedLocations: boolean,
): ReviewReportLine[] => [
    ...(detail.unsupported && (hasRelatedLocations || detail.status === "error")
        ? [
              {
                  channel: "warn" as const,
                  message:
                      "Warning: Partial location coverage; some review input is unsupported.",
              },
          ]
        : []),
    ...locationStatusLines(detail, hasRelatedLocations),
];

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
    return [
        ...results.flatMap((result, index) =>
            formatDetail(result, index, total),
        ),
        {
            channel: "log",
            message: `Details: ${selection.targets.length} selected / ${selection.eligible} eligible; ${selection.omitted} omitted by count.`,
        },
    ] satisfies ReviewReportLine[];
};
