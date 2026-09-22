import { expect, spyOn, test } from "bun:test";

import { printReviewResult, type ReviewResult } from "../src/review-result.ts";

test("review output remains sorted and preserves status channels", () => {
    const output: Array<{ channel: string; message: string }> = [];
    const log = spyOn(console, "log").mockImplementation((message) => {
        output.push({ channel: "log", message: String(message) });
    });
    const warn = spyOn(console, "warn").mockImplementation((message) => {
        output.push({ channel: "warn", message: String(message) });
    });
    const error = spyOn(console, "error").mockImplementation((message) => {
        output.push({ channel: "error", message: String(message) });
    });
    const result: ReviewResult = {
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

    try {
        expect(printReviewResult(result)).toEqual({
            status: "BLOCK",
            exitCode: 1,
        });
    } finally {
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
    }

    expect(output).toEqual([
        { channel: "error", message: "BLOCK     BLOCK_RULE: 0.950" },
        { channel: "warn", message: "WARN      WARN_RULE: 0.800" },
        { channel: "warn", message: "UNCERTAIN UNCERTAIN_RULE: 0.500" },
        { channel: "log", message: "PASS      PASS_RULE: 0.200" },
        { channel: "log", message: "Model: test-model" },
        { channel: "log", message: "Tokens: input=10, output=20" },
    ]);
});
