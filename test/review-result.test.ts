import { expect, test } from "bun:test";

import {
    analyzeReviewResult,
    type ReviewRow,
} from "../src/review/review-analysis.ts";
import {
    buildPartitionReport,
    buildReviewReport,
    type ReviewReportLine,
} from "../src/review/review-report.ts";
import {
    classify,
    printReviewResult,
    type ReviewOutput,
    type ReviewResult,
} from "../src/review/review-result.ts";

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
    { channel: "log", message: "Tokens: input=10, output=20" },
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

test("printReviewResult writes through its single-operation output", () => {
    const writtenLines: ReviewReportLine[] = [];
    const write: ReviewOutput = (line) => writtenLines.push(line);

    expect(printReviewResult(BLOCKING_RESULT, write)).toEqual({
        status: "BLOCK",
        exitCode: 1,
    });
    expect(writtenLines).toEqual(EXPECTED_LINES);
});

test("partition reports keep ERROR above BLOCK without averaging outcomes", () => {
    const cases = [
        {
            counts: { completed: 2, incomplete: 0, blocked: 0 },
            outcome: { status: "PASS", exitCode: 0 },
            summary: "Partitioned project review: PASS; 2 completed, 0 incomplete, 0 BLOCK partition(s).",
        },
        {
            counts: { completed: 2, incomplete: 0, blocked: 1 },
            outcome: { status: "BLOCK", exitCode: 1 },
            summary: "Partitioned project review: BLOCK; 2 completed, 0 incomplete, 1 BLOCK partition(s).",
        },
        {
            counts: { completed: 2, incomplete: 1, blocked: 1 },
            outcome: {
                status: "ERROR",
                exitCode: 2,
                message: "Partitioned project review: ERROR; 2 completed, 1 incomplete, 1 BLOCK partition(s).",
            },
            summary: "Partitioned project review: ERROR; 2 completed, 1 incomplete, 1 BLOCK partition(s).",
        },
    ] as const;

    for (const { counts, outcome, summary } of cases) {
        expect(buildPartitionReport(counts)).toEqual({
            lines: [{ channel: "log", message: summary }],
            outcome,
        });
    }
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
