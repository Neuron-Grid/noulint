import { expect, spyOn, test } from "bun:test";

import { runReviewRequest } from "../src/review/review-request.ts";
import type { ReviewInput } from "../src/review/review-source.ts";

const labels = {
    change: "git diff",
    noChanges: "No changes.",
    noReviewableChanges: "No reviewable source.",
    noDiff: "No diff.",
};

const response = {
    answers: { TEST_RULE: { noul: 0.1 } },
    model: "mock-model",
    usage: { input_tokens: 1, output_tokens: 1 },
};

test("request payload keeps git diff unchanged and sends whole-project source", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const log = spyOn(console, "log").mockImplementation(() => {});
    const fetch = async (_input: string, init?: RequestInit): Promise<Response> => {
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return Response.json(response);
    };
    const diff = "diff --git a/file.ts b/file.ts\n@@ -1 +1 @@\n-old\n+new\n";
    const diffInput: ReviewInput = {
        source: "diff",
        labels,
        changedPaths: ["file.ts"],
        reviewablePaths: ["file.ts"],
        diff,
        sourceContext: [
            { path: "file.ts", content: "new\n", truncated: false },
        ],
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
    const projectInput: ReviewInput = {
        source: "project",
        labels: { ...labels, change: "project" },
        changedPaths: ["file.ts", "other.ts"],
        reviewablePaths: ["file.ts", "other.ts"],
        diff: "",
        sourceContext: [
            { path: "file.ts", content: "new\n", truncated: false },
            { path: "other.ts", content: "other\n", truncated: false },
        ],
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };

    try {
        await runReviewRequest({
            input: diffInput,
            apiKey: "test-api-key",
            fetch,
        });
        await runReviewRequest({
            input: projectInput,
            apiKey: "test-api-key",
            fetch,
        });
    } finally {
        log.mockRestore();
    }

    const diffState = requests[0]?.state as Record<string, unknown>;
    const projectState = requests[1]?.state as Record<string, unknown>;

    expect(diffState.git_diff).toBe(diff);
    expect(diffState).not.toHaveProperty("staged_diff");
    expect(projectState).not.toHaveProperty("git_diff");
    expect(projectState.project_source).toEqual(projectInput.sourceContext);
    expect(JSON.stringify(requests)).not.toContain("the staged change");
});
