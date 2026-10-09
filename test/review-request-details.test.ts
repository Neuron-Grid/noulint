import { expect, spyOn, test } from "bun:test";
import type { Fetch, NoulQuestion } from "@/src/type/review/request.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";

import { runReviewRequest } from "@/src/review/request.ts";
import type {
    ReviewFileContext,
    ReviewInput,
} from "@/src/type/review/source.ts";
import type { ReviewDetailLimit } from "@/src/type/review/source.ts";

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

type ConsoleOutput = {
    all: string[];
    log: string[];
    warn: string[];
    error: string[];
};

const API_KEY = "review-details-test-api-key";
const API_URL = "https://api.typesafe.ai";
const MODEL = "review-details-test-model";

const sourceFile = (path: string, content: string): ReviewFileContext => ({
    path,
    content,
    truncated: false,
});

const createInput = (sourceContext: ReviewFileContext[]): ReviewInput => {
    const paths = sourceContext.map(({ path }) => path);

    return {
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
};

const parseRequest = (init?: RequestInit) => {
    const request: RequestPayload = JSON.parse(String(init?.body));
    return request;
};

const recordingFetch = (
    requests: RequestPayload[],
    respond: RequestHandler,
): Fetch =>
    async (_input, init) => {
        const request = parseRequest(init);
        requests.push(request);
        return respond(request, requests.length - 1);
    };

const baselineResponse = (answers: Record<string, { noul: number }>) =>
    Response.json({
        answers: completeReviewAnswers(answers),
        model: MODEL,
        usage: { input_tokens: 7, output_tokens: 3 },
    });

const detailResponse = (request: RequestPayload, probability: number) =>
    Response.json({
        answers: Object.fromEntries(
            Object.keys(request.questions).map((id) => [
                id,
                { type: "noul", noul: probability },
            ]),
        ),
        model: MODEL,
        usage: { input_tokens: 7, output_tokens: 3 },
    });

const maxTokensResponse = () =>
    Response.json(
        { detail: { error_type: "max_tokens_exceeded", message: "too large" } },
        { status: 400 },
    );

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
    const output: ConsoleOutput = { all: [], log: [], warn: [], error: [] };
    const capture = (channel: keyof Omit<ConsoleOutput, "all">) =>
        spyOn(console, channel).mockImplementation((message) => {
            const line = String(message);
            output[channel].push(line);
            output.all.push(line);
        });
    const log = capture("log");
    const warn = capture("warn");
    const error = capture("error");

    try {
        const outcome = await runReviewRequest({
            input,
            details,
            apiKey: API_KEY,
            apiUrl: API_URL,
            fetch,
        });
        return { outcome, output };
    } finally {
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
    }
};

test("selects globally by raw probability across partitions and counts repeated rules separately", async () => {
    const files = [
        sourceFile("src/first/a.ts", "export const firstMarker = 1;\n"),
        sourceFile("src/second/b.ts", "export const secondMarker = 2;\n"),
    ];
    const input = createInput(files);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        2,
        recordingFetch(requests, (request, requestIndex) => {
            if (requestIndex === 0) return maxTokensResponse();
            if (requestIndex === 1) {
                return baselineResponse({
                    F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
                    F02_MUTATION_SCOPE: { noul: 0.75 },
                });
            }
            if (requestIndex === 2) {
                return baselineResponse({
                    F01_SHARED_MUTABLE_STATE: { noul: 0.85 },
                    F03_EFFECT_SEPARATION: { noul: 0.5 },
                });
            }

            return detailResponse(
                request,
                request.state.review_paths[0] === "src/second/b.ts" ? 0.95 : 0.2,
            );
        }),
    );

    expect(captured.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toHaveLength(5);
    expect(requests.slice(1, 3).map(({ state }) => state.review_paths)).toEqual([
        ["src/first/a.ts"],
        ["src/second/b.ts"],
    ]);
    expect(
        requests.slice(3).map(({ state, questions }) => [
            state.review_paths,
            Object.keys(questions),
        ]),
    ).toEqual([
        [["src/second/b.ts"], ["F01_SHARED_MUTABLE_STATE:c1"]],
        [["src/first/a.ts"], ["F01_SHARED_MUTABLE_STATE:c1"]],
    ]);
    expect(
        captured.output.all.filter((line) => line.startsWith("Original:")),
    ).toEqual([
        "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.850",
        "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.800",
    ]);
    expect(
        captured.output.log.filter((line) => line.startsWith("Scope:")),
    ).toEqual([
        "Scope: project (partition 2)",
        "Scope: project (partition 1)",
    ]);
    expect(captured.output.log.filter((line) => line.startsWith("Question:"))).toEqual([
        "Question: Does the supplied project source introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?",
        "Question: Does the supplied project source introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?",
    ]);
    expect(captured.output.log).toContain("  Local result: BLOCK; p=0.950");
    expect(captured.output.log).toContain(
        "Details: 2 selected / 4 eligible; 2 omitted by count.",
    );
    expect(captured.output.log.slice(-3)).toEqual([
        "Overall evaluation usage: known usage requests=4, known input=28, known output=12 tokens; unknown usage requests=0",
        "Overall integrity/conformance usage: known usage requests=0, known input=0, known output=0 tokens; unknown usage requests=1",
        "Overall total provider usage: known usage requests=4, known input=28, known output=12 tokens; unknown usage requests=1",
    ]);
    expect(captured.output.all.join("\n")).not.toContain("firstMarker");
    expect(captured.output.all.join("\n")).not.toContain("secondMarker");
});

test("a selected detail failure does not refill the limit and hides the raw API error", async () => {
    const input = createInput([
        sourceFile("src/work.ts", "export const workMarker = true;\n"),
    ]);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        2,
        recordingFetch(requests, (_request, requestIndex) =>
            requestIndex === 0
                ? baselineResponse({
                      F01_SHARED_MUTABLE_STATE: { noul: 0.95 },
                      F02_MUTATION_SCOPE: { noul: 0.8 },
                      F03_EFFECT_SEPARATION: { noul: 0.75 },
                  })
                : errorResponse(`detail rejected with ${API_KEY}`),
        ),
    );

    expect(captured.outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: "Review request failed: Detail review request failed.",
    });
    expect(requests).toHaveLength(2);
    expect(Object.keys(requests[1]?.questions ?? {})).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
        "F02_MUTATION_SCOPE:c1",
    ]);
    expect(captured.output.all.filter((line) => line.startsWith("Original:"))).toEqual([
        "Original: BLOCK F01_SHARED_MUTABLE_STATE; p=0.950",
        "Original: WARN F02_MUTATION_SCOPE; p=0.800",
    ]);
    expect(captured.output.log).toContain(
        "Details: 2 selected / 3 eligible; 1 omitted by count.",
    );
    expect(captured.output.log.at(-1)).toBe(
        "Overall total provider usage: known usage requests=1, known input=7, known output=3 tokens; unknown usage requests=1",
    );
    expect(captured.output.error).toContain(
        "Local detail API failed; raw error details are omitted.",
    );
    expect(JSON.stringify(captured).includes(API_KEY)).toBe(false);
    expect(captured.output.error).toContain(
        "BLOCK     F01_SHARED_MUTABLE_STATE: 0.950",
    );
});

test("baseline partition errors dominate detail errors while successful scopes are detailed", async () => {
    const files = [
        sourceFile("src/fail/a.ts", "export const failedMarker = true;\n"),
        sourceFile("src/block/b.ts", "export const blockedMarker = true;\n"),
        sourceFile("src/warn/c.ts", "export const warnedMarker = true;\n"),
    ];
    const input = createInput(files);
    const detailSecret = "raw-detail-error-secret";
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        "all",
        recordingFetch(requests, (request, requestIndex) => {
            if (requestIndex === 0) return maxTokensResponse();
            const [path] = request.state.review_paths;
            if (path === "src/fail/a.ts") {
                return errorResponse(`baseline rejected with ${API_KEY}`);
            }
            if (path === "src/block/b.ts") {
                if (requestIndex === 4) {
                    return errorResponse(`detail rejected with ${detailSecret}`);
                }
                return baselineResponse({
                    F01_SHARED_MUTABLE_STATE: { noul: 0.95 },
                });
            }
            if (path === "src/warn/c.ts") {
                if (requestIndex === 5) return detailResponse(request, 0.95);
                return baselineResponse({
                    F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
                });
            }
            throw new Error(`Unexpected review scope: ${path}`);
        }),
    );

    const summary =
        "Partitioned project review: ERROR; 2 completed, 1 incomplete, 1 BLOCK partition(s).";
    expect(captured.outcome).toEqual({
        status: "ERROR",
        exitCode: 2,
        message: summary,
    });
    expect(requests).toHaveLength(6);
    expect(requests.slice(1, 4).map(({ state }) => state.review_paths)).toEqual([
        ["src/fail/a.ts"],
        ["src/block/b.ts"],
        ["src/warn/c.ts"],
    ]);
    expect(
        captured.output.log.filter((line) => line.startsWith("Scope:")),
    ).toEqual([
        "Scope: project (partition 2)",
        "Scope: project (partition 3)",
    ]);
    expect(captured.output.all.filter((line) => line.startsWith("Original:"))).toEqual([
        "Original: BLOCK F01_SHARED_MUTABLE_STATE; p=0.950",
        "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.800",
    ]);
    expect(captured.output.log).toContain("  Local result: BLOCK; p=0.950");
    expect(captured.output.all).toContain(summary);
    expect(captured.output.all.indexOf(summary)).toBeLessThan(
        captured.output.all.indexOf("DETAIL 1/2"),
    );
    expect(captured.output.all.join("\n")).toContain("TypeSafe request failed (HTTP 400). Raw error details are omitted.");
    expect(captured.output.all.join("\n")).not.toContain(API_KEY);
    expect(captured.output.all.join("\n")).not.toContain(detailSecret);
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
        message:
            "Review request failed: --details requires a non-negative safe integer or all.",
    });
    expect(fetchCalls).toBe(0);
});
