import { expect, spyOn, test } from "bun:test";
import type { MeceCertificate } from "@/src/review/mece.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import type { Fetch, NoulQuestion } from "@/src/type/review/request.ts";
import type {
    ReviewFileContext,
    ReviewInput,
    ReviewSourceName,
} from "@/src/type/review/source.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";

type RequestPayload = {
    model: string;
    state: {
        review_source: ReviewSourceName;
        review_paths: string[];
        project_source?: ReviewFileContext[];
        source_context?: ReviewFileContext[];
        git_diff?: string;
        review_scope?: string;
    };
    questions: Record<string, NoulQuestion>;
};

type CapturedOutput = {
    all: string[];
    log: string[];
    warn: string[];
    error: string[];
};

const API_KEY = "partition-test-api-key";
const MODEL = "jev-1.13.0";
const DIFF =
    "diff --git a/src/file.ts b/src/file.ts\n+export const changed = true;\n";

const createInput = (
    source: ReviewSourceName = "project",
    sourceContext: ReviewFileContext[] = [
        {
            path: "src/file.ts",
            content: "export const file = true;\n",
            truncated: false,
        },
    ],
): ReviewInput => {
    const paths = sourceContext.map(({ path }) => path);
    return {
        source,
        labels: {
            change: source,
            noChanges: "No changes.",
            noReviewableChanges: "No reviewable source.",
            noDiff: "No diff.",
        },
        changedPaths: paths,
        reviewablePaths: paths,
        diff: source === "project" ? "" : DIFF,
        sourceContext,
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
};

const captureOutput = () => {
    const output: CapturedOutput = { all: [], log: [], warn: [], error: [] };
    const capture = (channel: "log" | "warn" | "error") =>
        spyOn(console, channel).mockImplementation((message) => {
            const line = String(message);
            output[channel].push(line);
            output.all.push(line);
        });
    const spies = [capture("log"), capture("warn"), capture("error")];
    return {
        output,
        restore: () =>
            spies.forEach((spy) => {
                spy.mockRestore();
            }),
    };
};

const runCaptured = async (
    input: ReviewInput,
    fetch: Fetch,
    onCertificate?: (certificates: readonly MeceCertificate[]) => void,
) => {
    const captured = captureOutput();
    try {
        const outcome = await runReviewRequest(
            {
                input,
                apiKey: API_KEY,
                apiUrl: "https://api.typesafe.ai",
                fetch,
            },
            onCertificate,
        );
        return { outcome, output: captured.output };
    } finally {
        captured.restore();
    }
};

const successfulResponse = () =>
    Response.json({
        answers: completeReviewAnswers(),
        model: MODEL,
        usage: { input_tokens: 7, output_tokens: 3 },
    });

const requestFrom = (init?: RequestInit): RequestPayload =>
    JSON.parse(String(init?.body));

test("project review sends the complete input once and publishes one verified certificate bundle", async () => {
    const input = createInput("project", [
        {
            path: "src/a.ts",
            content: "export const a = true;\n",
            truncated: false,
        },
        {
            path: "src/b.ts",
            content: "export const b = true;\n",
            truncated: false,
        },
    ]);
    const requests: RequestPayload[] = [];
    const published: Array<readonly MeceCertificate[]> = [];
    const captured = await runCaptured(
        input,
        async (_url, init) => {
            requests.push(requestFrom(init));
            return successfulResponse();
        },
        (bundle) => published.push(bundle),
    );

    expect(captured.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.model).toBe(MODEL);
    expect(requests[0]?.state.review_source).toBe("project");
    expect(requests[0]?.state.review_paths).toEqual(["src/a.ts", "src/b.ts"]);
    expect(requests[0]?.state.project_source).toEqual(input.sourceContext);
    expect(requests[0]?.state).not.toHaveProperty("review_scope");
    expect(published).toHaveLength(1);
    expect(published[0]).toHaveLength(1);
    expect(published[0]?.[0]?.integrity.status).toBe("verified");
    expect(
        captured.output.all.some((line) =>
            line.startsWith("Audit integrity: verified;"),
        ),
    ).toBe(true);
});

test("truncated project context fails before HTTP and publishes no certificate", async () => {
    const input = createInput("project", [
        { path: "src/truncated.ts", content: "", truncated: true },
    ]);
    let fetchCalls = 0;
    const published: Array<readonly MeceCertificate[]> = [];
    const captured = await runCaptured(
        input,
        async () => {
            fetchCalls += 1;
            return successfulResponse();
        },
        (bundle) => published.push(bundle),
    );

    expect(captured.outcome.status).toBe("ERROR");
    expect(captured.outcome.exitCode).toBe(2);
    expect(fetchCalls).toBe(0);
    expect(published).toEqual([]);
    if (captured.outcome.status !== "ERROR")
        throw new Error("Expected an incomplete audit.");
    expect(captured.outcome.auditFailure?.certificate).toBe("not-issued");
    expect(captured.output.all).toEqual([]);
});

test.each([
    { source: "project", status: 400, errorType: "max_tokens_exceeded" },
    { source: "project", status: 413, errorType: "request_too_large" },
    { source: "diff", status: 400, errorType: "max_tokens_exceeded" },
    { source: "staged", status: 400, errorType: "max_tokens_exceeded" },
    { source: "working-tree", status: 400, errorType: "max_tokens_exceeded" },
] satisfies Array<{
    source: ReviewSourceName;
    status: number;
    errorType: string;
}>)(
    "$source HTTP $status fails closed without partition retry or publication",
    async ({ source, status, errorType }) => {
        const input = createInput(source);
        const requests: RequestPayload[] = [];
        const published: Array<readonly MeceCertificate[]> = [];
        const captured = await runCaptured(
            input,
            async (_url, init) => {
                requests.push(requestFrom(init));
                return Response.json(
                    {
                        detail: {
                            error_type: errorType,
                            message: `rejected for ${API_KEY}`,
                        },
                    },
                    { status },
                );
            },
            (bundle) => published.push(bundle),
        );

        expect(captured.outcome.status).toBe("ERROR");
        expect(captured.outcome.exitCode).toBe(2);
        expect(requests).toHaveLength(1);
        expect(requests[0]?.state.review_source).toBe(source);
        expect(requests[0]?.state.review_paths).toEqual(["src/file.ts"]);
        expect(requests[0]?.state).not.toHaveProperty("review_scope");
        expect(published).toEqual([]);
        expect(captured.output.all).not.toContain("Audit integrity: verified");
        expect(
            captured.output.all.some(
                (line) =>
                    line.startsWith("PASS") ||
                    line.startsWith("BLOCK") ||
                    line.startsWith("Question:"),
            ),
        ).toBe(false);
        expect(
            `${JSON.stringify(captured.outcome)}\n${captured.output.all.join("\n")}`,
        ).not.toContain(API_KEY);
    },
);
