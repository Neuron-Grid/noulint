import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runReview } from "@/src/review/review.ts";
import { withTemporaryRepository } from "@/test/git-test-helpers.ts";

const expectsApiKey = (
    message: string | undefined,
    apiKeyEnvironmentVariable = "TYPESAFE_API_KEY",
): void => {
    expect(message).toContain(`Missing ${apiKeyEnvironmentVariable}`);
};

test("programmatic detail limits are validated before input collection", async () => {
    const outcome = await withTemporaryRepository((cwd) =>
        runReview({ cwd, source: "project", details: -1 }),
    );

    expect(outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: "--details requires a non-negative safe integer or all.",
    });
});

test("project source is sent without requiring a diff", async () => {
    const outcome = await withTemporaryRepository((cwd) =>
        runReview({ cwd, source: "project" }),
    );

    expect(outcome.status).toBe("ERROR");
    expectsApiKey(outcome.status === "ERROR" ? outcome.message : undefined);
});

test("deletion-only git diff is sent without source context", async () => {
    const outcome = await withTemporaryRepository((cwd) => {
        rmSync(join(cwd, "tracked.ts"));
        return runReview({ cwd, source: "diff" });
    });

    expect(outcome.status).toBe("ERROR");
    expectsApiKey(outcome.status === "ERROR" ? outcome.message : undefined);
});

test("a custom endpoint key is required only when content needs sending", async () => {
    const apiUrl = "https://proxy.example/review";
    const noChanges = await withTemporaryRepository((cwd) =>
        runReview({
            cwd,
            source: "diff",
            apiKeyEnvironmentVariable: "NOULINT_API_KEY",
            apiUrl,
        }),
    );

    expect(noChanges.status).toBe("PASS");

    const changed = await withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, "tracked.ts"), "export const tracked = 2;\n");
        return runReview({
            cwd,
            source: "diff",
            apiKeyEnvironmentVariable: "NOULINT_API_KEY",
            apiUrl,
        });
    });

    expect(changed.status).toBe("ERROR");
    expectsApiKey(changed.status === "ERROR" ? changed.message : undefined, "NOULINT_API_KEY");
});
