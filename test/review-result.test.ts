import { expect, spyOn, test } from "bun:test";
import {
    reviewUsageForObservations,
    totalReviewUsage,
} from "@/src/audit/usage.ts";
import {
    analyzeReviewResult,
    type ReviewRow,
} from "@/src/reporting/analysis.ts";
import type {
    ReviewDetailResult,
    ReviewDetailSelection,
    ReviewDetailTarget,
} from "@/src/reporting/detail-model.ts";
import {
    classify,
    printReviewDetails,
    printReviewResult,
    type ReviewOutput,
    type ReviewResult,
    writeToConsole,
} from "@/src/reporting/output.ts";
import {
    buildDetailReport,
    buildReviewReport,
    type ReviewReportLine,
} from "@/src/reporting/report.ts";

const BLOCKING_RESULT: ReviewResult = {
    answers: {
        PASS_RULE: { noul: 0.2 },
        BLOCK_RULE: { noul: 0.95 },
        UNCERTAIN_RULE: { noul: 0.5 },
        WARN_RULE: { noul: 0.8 },
    },
    model: "test-model",
    usage: {
        input_tokens: 10,
        output_tokens: 20,
    },
};

const EXPECTED_ROWS = [
    {
        rule: "BLOCK_RULE",
        probability: 0.95,
        status: "BLOCK",
        channel: "error",
    },
    {
        rule: "WARN_RULE",
        probability: 0.8,
        status: "WARN",
        channel: "warn",
    },
    {
        rule: "UNCERTAIN_RULE",
        probability: 0.5,
        status: "UNCERTAIN",
        channel: "warn",
    },
    {
        rule: "PASS_RULE",
        probability: 0.2,
        status: "PASS",
        channel: "log",
    },
] satisfies ReviewRow[];

const EXPECTED_LINES = [
    { channel: "error", message: "BLOCK     BLOCK_RULE: 0.950" },
    { channel: "warn", message: "WARN      WARN_RULE: 0.800" },
    { channel: "warn", message: "UNCERTAIN UNCERTAIN_RULE: 0.500" },
    { channel: "log", message: "PASS      PASS_RULE: 0.200" },
    { channel: "log", message: "Model: test-model" },
    {
        channel: "log",
        message:
            "Evaluation usage: known usage requests=1, known input=10, known output=20 tokens; unknown usage requests=0",
    },
    {
        channel: "log",
        message:
            "Integrity/conformance usage: known usage requests=0, known input=0, known output=0 tokens; unknown usage requests=0",
    },
    {
        channel: "log",
        message:
            "Total provider usage: known usage requests=1, known input=10, known output=20 tokens; unknown usage requests=0",
    },
] satisfies ReviewReportLine[];

const DETAIL_QUESTION =
    "Does this change introduce shared mutable state that is not needed?";

const DETAIL_SCOPE: ReviewDetailTarget["scope"] = {
    index: 1,
    partitioned: false,
    input: {
        source: "project",
        labels: {
            change: "Project source",
            noChanges: "No changes.",
            noReviewableChanges: "No reviewable source.",
            noDiff: "No diff.",
        },
        changedPaths: ["src/private.ts"],
        reviewablePaths: ["src/private.ts"],
        diff: "PRIVATE DIFF STATE",
        sourceContext: [
            {
                path: "src/private.ts",
                content: "PRIVATE SOURCE CODE",
                truncated: false,
            },
        ],
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    },
    result: {
        answers: { PRIVATE_STATE: { noul: 0.99 } },
        model: "PRIVATE API STATE",
        usage: { input_tokens: 1, output_tokens: 1 },
    },
};

const DEFAULT_DETAIL_ROW: ReviewRow = {
    rule: "DEFAULT_RULE",
    probability: 0.8,
    status: "WARN",
    channel: "warn",
};

type DetailResultOptions = {
    index?: number;
    partitioned?: boolean;
    row?: ReviewRow;
    locations?: ReviewDetailResult["locations"];
    status?: ReviewDetailResult["status"];
    unsupported?: boolean;
};

const createDetailResult = (
    source: ReviewDetailTarget["scope"]["input"]["source"] = "project",
    {
        index = DETAIL_SCOPE.index,
        partitioned = DETAIL_SCOPE.partitioned,
        row = DEFAULT_DETAIL_ROW,
        locations = [],
        status = "located",
        unsupported = false,
    }: DetailResultOptions = {},
) =>
    ({
        target: {
            scope: {
                ...DETAIL_SCOPE,
                index,
                input: { ...DETAIL_SCOPE.input, source },
                partitioned,
            },
            row,
        },
        question: DETAIL_QUESTION,
        locations,
        status,
        unsupported,
    }) satisfies ReviewDetailResult;

const PROJECT_LOCAL_RESULTS = [
    {
        candidate: {
            id: "project-candidate",
            locations: [
                {
                    path: 'src/odd"name.ts',
                    side: "project",
                    startLine: 4,
                    endLine: 8,
                },
                {
                    path: "src/second.ts",
                    side: "project",
                    startLine: 10,
                    endLine: 12,
                },
            ],
            content: "PRIVATE CANDIDATE CODE",
        },
        probability: 0.95,
        status: "BLOCK",
    },
    {
        candidate: {
            id: "passing-candidate",
            locations: [
                {
                    path: "src/passing.ts",
                    side: "project",
                    startLine: 20,
                    endLine: 20,
                },
            ],
            content: "PRIVATE PASSING CODE",
        },
        probability: 0.2,
        status: "PASS",
    },
] satisfies ReviewDetailResult["locations"];

const DIFF_LOCAL_RESULTS = [
    {
        candidate: {
            id: "diff-candidate",
            locations: [
                {
                    path: "src/diff.ts",
                    side: "old",
                    startLine: 3,
                    endLine: 4,
                },
                {
                    path: "src/diff.ts",
                    side: "new",
                    startLine: 3,
                    endLine: 5,
                },
            ],
            content: "PRIVATE DIFF CANDIDATE CODE",
        },
        probability: 0.84,
        status: "WARN",
    },
] satisfies ReviewDetailResult["locations"];

const WORKING_TREE_LOCAL_RESULTS = [
    {
        candidate: {
            id: "working-tree-candidate",
            locations: [
                {
                    path: "src/working-tree.ts",
                    side: "new",
                    startLine: 6,
                    endLine: 9,
                },
            ],
            content: "PRIVATE WORKING TREE CODE",
        },
        probability: 0.55,
        status: "UNCERTAIN",
    },
] satisfies ReviewDetailResult["locations"];

const STAGED_LOCAL_RESULTS = [
    {
        candidate: {
            id: "staged-candidate",
            locations: [
                {
                    path: "src/staged.ts",
                    side: "old",
                    startLine: 12,
                    endLine: 13,
                },
                {
                    path: "src/staged.ts",
                    side: "new",
                    startLine: 12,
                    endLine: 14,
                },
            ],
            content: "PRIVATE STAGED CODE",
        },
        probability: 0.98,
        status: "BLOCK",
    },
] satisfies ReviewDetailResult["locations"];

const UNLOCATED_DETAIL = createDetailResult("project", {
    status: "unlocated",
});

const UNLOCATED_SELECTION: ReviewDetailSelection = {
    targets: [UNLOCATED_DETAIL.target],
    eligible: 1,
    omitted: 0,
};

const DETAIL_RESULTS = [
    createDetailResult("project", {
        locations: PROJECT_LOCAL_RESULTS,
        unsupported: true,
    }),
    createDetailResult("diff", {
        row: {
            rule: "DIFF_RULE",
            probability: 0.95,
            status: "BLOCK",
            channel: "error",
        },
        locations: DIFF_LOCAL_RESULTS,
    }),
    createDetailResult("working-tree", {
        row: {
            rule: "WORKING_TREE_RULE",
            probability: 0.5,
            status: "UNCERTAIN",
            channel: "warn",
        },
        locations: WORKING_TREE_LOCAL_RESULTS,
    }),
    createDetailResult("staged", {
        row: {
            rule: "STAGED_RULE",
            probability: 0.8,
            status: "WARN",
            channel: "warn",
        },
        locations: STAGED_LOCAL_RESULTS,
    }),
    createDetailResult("project", {
        row: {
            rule: "UNSUPPORTED_RULE",
            probability: 0.9,
            status: "BLOCK",
            channel: "error",
        },
        status: "unsupported",
        unsupported: true,
    }),
    UNLOCATED_DETAIL,
    createDetailResult("project", {
        row: {
            rule: "ERROR_RULE",
            probability: 0.91,
            status: "BLOCK",
            channel: "error",
        },
        status: "error",
    }),
] satisfies ReviewDetailResult[];

const DETAIL_SELECTION: ReviewDetailSelection = {
    targets: DETAIL_RESULTS.map(({ target }) => target),
    eligible: 8,
    omitted: 1,
};

const EXPECTED_DETAIL_LINES = [
    { channel: "log", message: "DETAIL 1/7" },
    { channel: "warn", message: "Original: WARN DEFAULT_RULE; p=0.800" },
    { channel: "log", message: "Scope: project" },
    { channel: "log", message: `Question: ${DETAIL_QUESTION}` },
    {
        channel: "warn",
        message:
            "Warning: Partial location coverage; some review input is unsupported.",
    },
    {
        channel: "log",
        message: 'Related candidate: "src/odd\\"name.ts":4-8 (project source)',
    },
    {
        channel: "log",
        message: 'Related candidate: "src/second.ts":10-12 (project source)',
    },
    { channel: "log", message: "  Local result: BLOCK; p=0.950" },
    { channel: "log", message: "DETAIL 2/7" },
    { channel: "error", message: "Original: BLOCK DIFF_RULE; p=0.950" },
    { channel: "log", message: "Scope: diff" },
    { channel: "log", message: `Question: ${DETAIL_QUESTION}` },
    {
        channel: "log",
        message: 'Related candidate: "src/diff.ts":3-4 (old index)',
    },
    {
        channel: "log",
        message: 'Related candidate: "src/diff.ts":3-5 (new working tree)',
    },
    { channel: "log", message: "  Local result: WARN; p=0.840" },
    { channel: "log", message: "DETAIL 3/7" },
    {
        channel: "warn",
        message: "Original: UNCERTAIN WORKING_TREE_RULE; p=0.500",
    },
    { channel: "log", message: "Scope: working-tree" },
    { channel: "log", message: `Question: ${DETAIL_QUESTION}` },
    {
        channel: "log",
        message:
            'Related candidate: "src/working-tree.ts":6-9 (new working tree)',
    },
    { channel: "log", message: "  Local result: UNCERTAIN; p=0.550" },
    { channel: "log", message: "DETAIL 4/7" },
    { channel: "warn", message: "Original: WARN STAGED_RULE; p=0.800" },
    { channel: "log", message: "Scope: staged" },
    { channel: "log", message: `Question: ${DETAIL_QUESTION}` },
    {
        channel: "log",
        message: 'Related candidate: "src/staged.ts":12-13 (old HEAD)',
    },
    {
        channel: "log",
        message: 'Related candidate: "src/staged.ts":12-14 (new index)',
    },
    { channel: "log", message: "  Local result: BLOCK; p=0.980" },
    { channel: "log", message: "DETAIL 5/7" },
    { channel: "error", message: "Original: BLOCK UNSUPPORTED_RULE; p=0.900" },
    { channel: "log", message: "Scope: project" },
    { channel: "log", message: `Question: ${DETAIL_QUESTION}` },
    {
        channel: "warn",
        message:
            "Location status: unsupported input; no related location was identified.",
    },
    { channel: "log", message: "DETAIL 6/7" },
    { channel: "warn", message: "Original: WARN DEFAULT_RULE; p=0.800" },
    { channel: "log", message: "Scope: project" },
    { channel: "log", message: `Question: ${DETAIL_QUESTION}` },
    {
        channel: "warn",
        message: "Location status: no related location was identified.",
    },
    { channel: "log", message: "DETAIL 7/7" },
    { channel: "error", message: "Original: BLOCK ERROR_RULE; p=0.910" },
    { channel: "log", message: "Scope: project" },
    { channel: "log", message: `Question: ${DETAIL_QUESTION}` },
    {
        channel: "error",
        message: "Local detail API failed; raw error details are omitted.",
    },
    {
        channel: "log",
        message: "Details: 7 selected / 8 eligible; 1 omitted by count.",
    },
] satisfies ReviewReportLine[];

const EXPECTED_UNLOCATED_LINES = [
    { channel: "log", message: "DETAIL 1/1" },
    { channel: "warn", message: "Original: WARN DEFAULT_RULE; p=0.800" },
    { channel: "log", message: "Scope: project" },
    { channel: "log", message: `Question: ${DETAIL_QUESTION}` },
    {
        channel: "warn",
        message: "Location status: no related location was identified.",
    },
    {
        channel: "log",
        message: "Details: 1 selected / 1 eligible; 0 omitted by count.",
    },
] satisfies ReviewReportLine[];

test("classification preserves status thresholds", () => {
    expect([
        classify(0.9),
        classify(0.7),
        classify(0.3),
        classify(0.5),
    ]).toEqual(["BLOCK", "WARN", "PASS", "UNCERTAIN"]);
});

test("review analysis sorts rows and derives the blocking outcome", () => {
    expect(analyzeReviewResult(BLOCKING_RESULT)).toEqual({
        rows: EXPECTED_ROWS,
        outcome: {
            status: "BLOCK",
            exitCode: 1,
        },
    });
});

test("review report preserves formatted output ordering and channels", () => {
    expect(buildReviewReport(BLOCKING_RESULT)).toEqual({
        lines: EXPECTED_LINES,
        outcome: {
            status: "BLOCK",
            exitCode: 1,
        },
    });
});

test("review report separates adopted evaluation usage from integrity evidence", () => {
    const result: ReviewResult = {
        ...BLOCKING_RESULT,
        evidence: {
            requestHash: "a".repeat(64),
            sourceHash: "b".repeat(64),
            questionSetHash: "c".repeat(64),
            integrityStatus: "verified",
            method: "test-integrity",
            usage: [
                { stage: "actual-1", inputTokens: 10, outputTokens: 20 },
                { stage: "actual-2", inputTokens: 10, outputTokens: 20 },
                { stage: "baseline-1", inputTokens: 2, outputTokens: 0 },
                { stage: "actual-final", inputTokens: 10, outputTokens: 20 },
                { stage: "calibration-overflow", status: 413 },
            ],
        },
    };

    expect(buildReviewReport(result).lines.slice(-4)).toEqual([
        { channel: "log", message: "Model: test-model" },
        {
            channel: "log",
            message:
                "Evaluation usage: known usage requests=1, known input=10, known output=20 tokens; unknown usage requests=0",
        },
        {
            channel: "log",
            message:
                "Integrity/conformance usage: known usage requests=3, known input=22, known output=40 tokens; unknown usage requests=1",
        },
        {
            channel: "log",
            message:
                "Total provider usage: known usage requests=4, known input=32, known output=60 tokens; unknown usage requests=1",
        },
    ]);
});

test("rejected actual-1 usage is integrity and unknown usage stays out of token sums", () => {
    expect(
        reviewUsageForObservations(
            [
                {
                    stage: "actual-1",
                    kind: "evaluation",
                    inputTokens: 10,
                    outputTokens: 2,
                },
                { stage: "actual-1", kind: "evaluation", status: 413 },
            ],
            { rejected: true },
        ),
    ).toEqual({
        evaluation: { requests: 0, input_tokens: 0, output_tokens: 0 },
        integrity: {
            requests: 1,
            input_tokens: 10,
            output_tokens: 2,
            unknownUsageRequests: 1,
        },
    });
});

test("review usage rejects an unsafe observation at its public boundary", () => {
    expect(() =>
        reviewUsageForObservations([
            {
                stage: "actual-1",
                inputTokens: Number.MAX_SAFE_INTEGER + 1,
                outputTokens: 0,
            },
        ]),
    ).toThrow("Review usage evidence is invalid.");
});

test("unknown usage request totals reject unsafe sums", () => {
    expect(() =>
        totalReviewUsage({
            evaluation: {
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                unknownUsageRequests: Number.MAX_SAFE_INTEGER,
            },
            integrity: {
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                unknownUsageRequests: 1,
            },
        }),
    ).toThrow(/safe integer range/);
    expect(() =>
        totalReviewUsage({
            evaluation: {
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                unknownUsageRequests: Number.MAX_SAFE_INTEGER,
            },
            integrity: {
                requests: 0,
                input_tokens: 0,
                output_tokens: 0,
                unknownUsageRequests: 1,
            },
        }),
    ).toThrow(RangeError);
});

test("printReviewResult writes through its single-operation output", () => {
    const writtenLines: ReviewReportLine[] = [];
    const write: ReviewOutput = (line) => writtenLines.push(line);

    expect(printReviewResult(BLOCKING_RESULT, write)).toEqual({
        status: "BLOCK",
        exitCode: 1,
    });
    expect(writtenLines).toEqual(EXPECTED_LINES);
});

test("review outcome passes when no rule blocks", () => {
    const result: ReviewResult = {
        answers: {
            WARN_RULE: { noul: 0.8 },
            UNCERTAIN_RULE: { noul: 0.5 },
            PASS_RULE: { noul: 0.2 },
        },
        model: "test-model",
        usage: {
            input_tokens: 10,
            output_tokens: 20,
        },
    };

    expect(analyzeReviewResult(result).outcome).toEqual({
        status: "PASS",
        exitCode: 0,
    });
});

test("detail reports preserve questions and separate original and local results", () => {
    const lines = buildDetailReport(DETAIL_RESULTS, DETAIL_SELECTION);

    expect(lines).toEqual(EXPECTED_DETAIL_LINES);
    const output = lines.map(({ message }) => message).join("\n");
    expect(output).not.toContain("PRIVATE DIFF STATE");
    expect(output).not.toContain("PRIVATE SOURCE CODE");
    expect(output).not.toContain("PRIVATE API STATE");
    expect(output).not.toContain("PRIVATE CANDIDATE CODE");
    expect(output).not.toContain("PRIVATE PASSING CODE");
    expect(output).not.toContain("PRIVATE DIFF CANDIDATE CODE");
    expect(output).not.toContain("PRIVATE WORKING TREE CODE");
    expect(output).not.toContain("PRIVATE STAGED CODE");
});

test("unsupported and error details report coverage without non-PASS locations", () => {
    const passOnlyLocations = PROJECT_LOCAL_RESULTS.filter(
        ({ status }) => status === "PASS",
    );
    const results = [
        createDetailResult("project", {
            status: "unsupported",
            unsupported: true,
            locations: passOnlyLocations,
        }),
        createDetailResult("project", {
            status: "error",
            unsupported: true,
            locations: passOnlyLocations,
        }),
    ];
    const selection: ReviewDetailSelection = {
        targets: results.map(({ target }) => target),
        eligible: 2,
        omitted: 0,
    };

    const statusLines = buildDetailReport(results, selection).filter(
        ({ message }) =>
            message.startsWith("Location status:") ||
            message.startsWith("Warning: Partial location coverage;") ||
            message.startsWith("Local detail API failed;"),
    );

    expect(statusLines).toEqual([
        {
            channel: "warn",
            message:
                "Location status: unsupported input; no related location was identified.",
        },
        {
            channel: "warn",
            message:
                "Warning: Partial location coverage; some review input is unsupported.",
        },
        {
            channel: "error",
            message: "Local detail API failed; raw error details are omitted.",
        },
    ]);
});

test("printReviewDetails writes through its output and returns void", () => {
    const writtenLines: ReviewReportLine[] = [];
    const write: ReviewOutput = (line) => writtenLines.push(line);

    expect(
        printReviewDetails([UNLOCATED_DETAIL], UNLOCATED_SELECTION, write),
    ).toBeUndefined();
    expect(writtenLines).toEqual(EXPECTED_UNLOCATED_LINES);
});

test("the console output routes each report channel to its console method", () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const error = spyOn(console, "error").mockImplementation(() => {});

    try {
        printReviewDetails(
            [UNLOCATED_DETAIL],
            UNLOCATED_SELECTION,
            writeToConsole,
        );

        expect(log.mock.calls).toEqual([
            ["DETAIL 1/1"],
            ["Scope: project"],
            [`Question: ${DETAIL_QUESTION}`],
            ["Details: 1 selected / 1 eligible; 0 omitted by count."],
        ]);
        expect(warn.mock.calls).toEqual([
            ["Original: WARN DEFAULT_RULE; p=0.800"],
            ["Location status: no related location was identified."],
        ]);
        expect(error.mock.calls).toEqual([]);
    } finally {
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
    }
});
