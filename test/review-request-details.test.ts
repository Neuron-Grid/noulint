import { expect, test } from "bun:test";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import type {
    ReviewDetailLimit,
    ReviewFileContext,
    ReviewInput,
} from "@/src/audit/input.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import {
    createReviewSourceSnapshot,
    hashSnapshotValue,
} from "@/src/audit/snapshot.ts";
import type {
    ReviewDirectoryIdentity,
    ReviewFileIdentity,
} from "@/src/audit/source-identity.ts";
import { runReviewRequest } from "@/src/review/request.ts";
import {
    completeReviewAnswers,
    recordReport,
} from "@/test/review-test-helpers.ts";

type RequestState = {
    task: string;
    evaluation_policy: string[];
    review_source: string;
    review_paths: string[];
    project_source?: ReviewFileContext[];
    review_scope?: string;
};

type RequestPayload = {
    model: string;
    state: RequestState;
    questions: Record<string, NoulQuestion>;
};

type RequestHandler = (
    request: RequestPayload,
    requestIndex: number,
) => Response | Promise<Response>;

const API_KEY = "review-details-test-api-key";
const API_URL = "https://api.typesafe.ai";
const MODEL = "jev-1.13.0";

const rootDirectory: ReviewDirectoryIdentity = {
    path: ".",
    dev: "1",
    ino: "1",
    mode: "40755",
    mtimeNs: "1",
    ctimeNs: "1",
};

const sourceFile = (path: string, content: string): ReviewFileContext => ({
    path,
    content,
    truncated: false,
});

const createFileIdentity = (
    index: number,
    content: string,
): ReviewFileIdentity => ({
    kind: "filesystem",
    dev: "1",
    ino: String(index + 2),
    mode: "100644",
    size: String(new TextEncoder().encode(content).byteLength),
    mtimeNs: "1",
    ctimeNs: "1",
    fileType: "file",
    ancestors: [rootDirectory],
});

const createInput = (sourceContext: ReviewFileContext[]): ReviewInput => {
    const paths = sourceContext.map(({ path }) => path);

    const input: ReviewInput = {
        source: "project",
        labels: {
            change: "project",
            noChanges: "No project files.",
            noReviewableChanges: "No reviewable project files.",
            noDiff: "Project review does not use a diff.",
        },
        changedPaths: paths,
        reviewablePaths: paths,
        diff: "",
        sourceContext,
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
    input.snapshot = createReviewSourceSnapshot(input, {
        expectedSources: paths,
        files: sourceContext.map((file, index) => ({
            path: file.path,
            contentHash: hashSnapshotValue(file.content),
            identity: createFileIdentity(index, file.content),
        })),
        exclusions: [],
        directories: [rootDirectory],
    });
    return input;
};

const parseRequest = (init?: RequestInit) => {
    const request: RequestPayload = JSON.parse(String(init?.body));
    return request;
};

const recordingFetch =
    (requests: RequestPayload[], respond: RequestHandler): Fetch =>
    async (_input, init) => {
        const request = parseRequest(init);
        requests.push(request);
        return respond(request, requests.length - 1);
    };

const baselineResponse = (
    answers: Record<string, { noul: number }>,
    usage = { input_tokens: 7, output_tokens: 3 },
) =>
    Response.json({
        answers: completeReviewAnswers(answers),
        model: MODEL,
        usage,
    });

const detailResponse = (
    request: RequestPayload,
    probability: number,
    usage = { input_tokens: 7, output_tokens: 3 },
) =>
    Response.json({
        answers: Object.fromEntries(
            Object.keys(request.questions).map((id) => [
                id,
                { type: "noul", noul: probability },
            ]),
        ),
        model: MODEL,
        usage,
    });

const errorResponse = (message: string) =>
    Response.json(
        { detail: { error_type: "invalid_request", message } },
        { status: 400 },
    );

const runWithCapturedConsole = async (
    input: ReviewInput,
    details: ReviewDetailLimit,
    fetch: Fetch,
) => {
    const recorded = recordReport();
    const outcome = await runReviewRequest(
        { input, details, apiKey: API_KEY, apiUrl: API_URL, fetch },
        undefined,
        undefined,
        recorded.output,
    );
    return { outcome, output: recorded.report };
};

test("selects highest-probability detail targets while retaining complete project context", async () => {
    const files = [
        sourceFile("src/first/a.ts", "export const firstMarker = 1;\n"),
    ];
    const input = createInput(files);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        2,
        recordingFetch(requests, (request, requestIndex) =>
            requestIndex === 0
                ? baselineResponse({
                      F01_SHARED_MUTABLE_STATE: { noul: 0.85 },
                      F02_MUTATION_SCOPE: { noul: 0.75 },
                      F03_EFFECT_SEPARATION: { noul: 0.2 },
                  })
                : detailResponse(request, 0.95),
        ),
    );

    expect(captured.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toHaveLength(2);
    const baseline = requests[0];
    const detail = requests[1];
    if (!baseline || !detail)
        throw new Error("Expected one baseline and one detail request.");
    expect(baseline.state.review_paths).toEqual(["src/first/a.ts"]);
    expect(baseline.state.project_source).toEqual(files);
    expect(detail.state.review_paths).toEqual(["src/first/a.ts"]);
    expect(detail.state.project_source).toEqual(files);
    expect(Object.keys(detail.questions)).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
        "F02_MUTATION_SCOPE:c1",
    ]);
    expect(detail.state).not.toHaveProperty("review_scope");
    expect(
        captured.output.all.filter((line) => line.startsWith("Original:")),
    ).toEqual([
        "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.850",
        "Original: WARN F02_MUTATION_SCOPE; p=0.750",
    ]);
    expect(captured.output.log).toContain(
        "Details: 2 selected / 2 eligible; 0 omitted by count.",
    );
    expect(captured.output.all.join("\n")).not.toMatch(/partition/i);
    expect(captured.output.all.join("\n")).not.toContain("firstMarker");
    expect(captured.output.all.join("\n")).not.toContain("secondMarker");
});

const expectDetailFailure = (
    captured: ReturnType<typeof recordReport>,
    outcome: Awaited<ReturnType<typeof runReviewRequest>>,
) => {
    expect(
        captured.report.all.some(
            (line) =>
                line.startsWith("Original:") ||
                line.startsWith("Question:") ||
                line.startsWith("DETAIL "),
        ),
    ).toBe(false);
    expect(captured.report.all.join("\n")).toContain(
        "Overall total provider usage:",
    );
    expect(captured.report.all.join("\n")).not.toContain(
        "BLOCK     F01_SHARED_MUTABLE_STATE",
    );
    const report =
        outcome.status === "ERROR" ? outcome.auditFailure : undefined;
    expect(report).toMatchObject({
        failureCount: 2,
        failedEvaluationCount: 2,
        aggregation: "not-issued",
        certificate: "not-issued",
    });
    expect(report?.errors.map(({ code }) => code)).toEqual([
        "provider-evaluation-failed",
        "provider-evaluation-failed",
    ]);
    expect(
        report?.lifecycle.map(({ questionId, questionState, status }) => [
            questionId,
            questionState,
            status,
        ]),
    ).toEqual([
        ["F01_SHARED_MUTABLE_STATE:c1", "sent-unanswered", "ERROR"],
        ["F02_MUTATION_SCOPE:c1", "sent-unanswered", "ERROR"],
    ]);
};

test("a selected detail failure does not refill the limit and hides the raw API error", async () => {
    const input = createInput([
        sourceFile("src/work.ts", "export const workMarker = true;\n"),
    ]);
    const requests: RequestPayload[] = [];
    const recorded = recordReport();
    let certificatePublished = false;
    let beforePublishCalled = false;
    const outcome = await runReviewRequest(
        {
            input,
            details: 2,
            apiKey: API_KEY,
            apiUrl: API_URL,
            fetch: recordingFetch(requests, (_request, requestIndex) =>
                requestIndex === 0
                    ? baselineResponse({
                          F01_SHARED_MUTABLE_STATE: { noul: 0.95 },
                          F02_MUTATION_SCOPE: { noul: 0.8 },
                          F03_EFFECT_SEPARATION: { noul: 0.75 },
                      })
                    : errorResponse(`detail rejected with ${API_KEY}`),
            ),
        },
        () => {
            certificatePublished = true;
        },
        () => {
            beforePublishCalled = true;
        },
        recorded.output,
    );
    const captured = { outcome, output: recorded.report };

    expect(captured.outcome).toMatchObject({
        status: "ERROR",
        exitCode: 2,
        message:
            "Audit incomplete: 2 obligation(s) in ERROR. Provider evaluation did not complete successfully.",
    });
    expect(beforePublishCalled).toBe(false);
    expect(certificatePublished).toBe(false);
    if (captured.outcome.status !== "ERROR")
        throw new Error("Expected detail audit failure.");
    expect(captured.outcome.usageAttempts).toHaveLength(5);
    expect(requests).toHaveLength(5);
    expect(Object.keys(requests[1]?.questions ?? {})).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
        "F02_MUTATION_SCOPE:c1",
    ]);
    expectDetailFailure(recorded, captured.outcome);
    expect(JSON.stringify(captured).includes(API_KEY)).toBe(false);
    expect(JSON.stringify(captured)).not.toContain("detail rejected with");
});

test("usage overflow keeps its original detail failure instead of blaming later unsent work", async () => {
    const input = createInput(
        Array.from({ length: 17 }, (_, index) =>
            sourceFile(`src/file-${index}.ts`, "export const value = 1;\n"),
        ),
    );
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        1,
        recordingFetch(requests, (request, index) =>
            index === 0
                ? baselineResponse(
                      { F01_SHARED_MUTABLE_STATE: { noul: 0.8 } },
                      {
                          input_tokens: Number.MAX_SAFE_INTEGER,
                          output_tokens: 0,
                      },
                  )
                : detailResponse(request, 0.1, {
                      input_tokens: 1,
                      output_tokens: 0,
                  }),
        ),
    );
    expect(captured.outcome).toMatchObject({
        status: "ERROR",
        message:
            "Detail audit is incomplete; no certificate or normal verdict was published.",
    });
    if (captured.outcome.status !== "ERROR")
        throw new Error("Expected usage overflow to fail the detail audit.");
    expect(captured.outcome.auditFailure).toBeUndefined();
    expect(captured.outcome.usageAttempts).toHaveLength(3);
    expect(requests).toHaveLength(3);
    expect(captured.output.all.join("\n")).toContain(
        "Provider usage totals are invalid; only the attempt ledger is available.",
    );
});

test("an incomplete baseline request makes no detail request and publishes no normal report", async () => {
    const input = createInput([
        sourceFile("src/work.ts", "export const workMarker = true;\n"),
    ]);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        "all",
        recordingFetch(requests, () =>
            errorResponse(`baseline rejected with ${API_KEY}`),
        ),
    );

    expect(captured.outcome.status).toBe("ERROR");
    expect(captured.outcome.exitCode).toBe(2);
    expect(requests).toHaveLength(4);
    expect(requests[0]?.state.review_paths).toEqual(["src/work.ts"]);
    expect(
        captured.output.all.some(
            (line) =>
                line.startsWith("Original:") ||
                line.startsWith("Question:") ||
                line.startsWith("DETAIL "),
        ),
    ).toBe(false);
    expect(JSON.stringify(captured).includes(API_KEY)).toBe(false);
    expect(captured.output.all.join("\n")).not.toMatch(
        /Partitioned project review/i,
    );
});

test("all-PASS details print zero eligible judgments without an extra request", async () => {
    const input = createInput([
        sourceFile("src/clean.ts", "export const cleanMarker = true;\n"),
    ]);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        "all",
        recordingFetch(requests, () =>
            baselineResponse({
                F01_SHARED_MUTABLE_STATE: { noul: 0.2 },
                F02_MUTATION_SCOPE: { noul: 0.3 },
            }),
        ),
    );

    expect(captured.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toHaveLength(1);
    expect(captured.output.log.at(-1)).toBe(
        "Details: 0 selected / 0 eligible; 0 omitted by count.",
    );
    expect(captured.output.all.some((line) => line.startsWith("DETAIL "))).toBe(
        false,
    );
});

test("direct request callers validate details before making an API call", async () => {
    const input = createInput([
        sourceFile("src/work.ts", "export const work = true;\n"),
    ]);
    let fetchCalls = 0;
    const outcome = await runReviewRequest({
        input,
        details: -1,
        apiKey: API_KEY,
        apiUrl: API_URL,
        fetch: async () => {
            fetchCalls += 1;
            return baselineResponse({
                F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
            });
        },
    });

    expect(outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: "--details requires a non-negative safe integer or all.",
    });
    expect(fetchCalls).toBe(0);
});
