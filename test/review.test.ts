import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { runReview } from "../src/review.ts";
import { withTemporaryRepository } from "./git-test-helpers.ts";

const expectsApiKey = (message: string | undefined): void => {
    expect(message).toContain("Missing TYPESAFE_API_KEY");
};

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
