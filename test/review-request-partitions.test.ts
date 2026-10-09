import { expect, spyOn, test } from "bun:test";
import type { Fetch } from "@/src/type/review/request.ts";
import { completeReviewAnswers } from "@/test/review-test-helpers.ts";

import { runReviewRequest } from "@/src/review/request.ts";
import type {
    ReviewFileContext,
    ReviewInput,
    ReviewSourceName,
} from "@/src/review/source.ts";
import type { ReviewDetailLimit } from "@/src/type/review/source.ts";

type RequestState = {
    task: string;
    evaluation_policy: string[];
    review_source: string;
    review_paths: string[];
    project_source?: ReviewFileContext[];
    source_context?: ReviewFileContext[];
    git_diff?: string;
    review_scope?: string;
};

type RequestPayload = {
    model: string;
    state: RequestState;
    questions: object;
};

type ConsoleOutput = {
    all: string[];
    log: string[];
    warn: string[];
    error: string[];
};

type RequestHandler = (
    request: RequestPayload,
    requestIndex: number,
) => Response | Promise<Response>;

const API_KEY = "partition-test-api-key";
const API_URL = "https://api.typesafe.ai";
const MODEL = "partition-test-model";

const sourceFile = (
    path: string,
    content: string,
    truncated = false,
): ReviewFileContext => ({ path, content, truncated });

const fileAt = (
    files: readonly ReviewFileContext[],
    index: number,
): ReviewFileContext => {
    const file = files[index];
    if (!file) throw new Error(`Missing test fixture at index ${index}.`);
    return file;
};

const createInput = (
    sourceContext: ReviewFileContext[],
    source: ReviewSourceName = "project",
): ReviewInput => {
    const paths = sourceContext.map((file) => file.path);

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
        diff:
            source === "project"
                ? ""
                : "diff --git a/src/file.ts b/src/file.ts\n+export const changed = true;\n",
        sourceContext,
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
};

const requestFrom = (init?: RequestInit): RequestPayload =>
    JSON.parse(String(init?.body));

const recordingFetch = (
    requests: RequestPayload[],
    respond: RequestHandler,
): Fetch =>
    async (_input, init) => {
        const request = requestFrom(init);
        requests.push(request);
        return respond(request, requests.length - 1);
    };

const runWithCapturedConsole = async (
    input: ReviewInput,
    fetch: Fetch,
    apiKey = API_KEY,
    details?: ReviewDetailLimit,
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
        const requestOptions = { input, apiKey, apiUrl: API_URL, fetch };
        const outcome = await runReviewRequest(
            details === undefined
                ? requestOptions
                : { ...requestOptions, details },
        );
        return { outcome, output };
    } finally {
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
    }
};

const successResponse = (probability: number): Response =>
    Response.json({
        answers: completeReviewAnswers({ F01_SHARED_MUTABLE_STATE: { noul: probability } }),
        model: MODEL,
        usage: { input_tokens: 7, output_tokens: 3 },
    });

const maxTokensResponse = (
    message = "source exceeds the request token limit",
): Response =>
    Response.json(
        { detail: { error_type: "max_tokens_exceeded", message } },
        { status: 400 },
    );

const sameFiles = (
    request: RequestPayload,
    files: readonly ReviewFileContext[],
): boolean =>
    JSON.stringify(request.state.review_paths) ===
    JSON.stringify(files.map((file) => file.path));

const expectWholeProjectRequest = (
    request: RequestPayload | undefined,
    input: ReviewInput,
): void => {
    expect(request?.state.review_source).toBe("project");
    expect(request?.state.review_paths).toEqual(input.reviewablePaths);
    expect(request?.state.project_source).toEqual(input.sourceContext);
    expect(request?.state).not.toHaveProperty("review_scope");
};

const expectPartitionRequest = (
    request: RequestPayload,
    initial: RequestPayload,
    files: ReviewFileContext[],
): void => {
    expect(request.state.review_source).toBe("project");
    expect(request.state.review_scope).toBe("partition");
    expect(request.state.review_paths).toEqual(files.map((file) => file.path));
    expect(request.state.project_source).toEqual(files);
    expect(request.questions).toEqual(initial.questions);

    const policy = request.state.evaluation_policy.join("\n");
    expect(request.state.evaluation_policy).not.toEqual(
        initial.state.evaluation_policy,
    );
    expect(policy).toMatch(/partition/i);
    expect(policy).toMatch(
        /not.{0,50}(whole.?project|entire project)|(whole.?project|entire project).{0,50}not|subset|partial/i,
    );
};

test("details omitted and details zero preserve the baseline request and output", async () => {
    const input = createInput([
        sourceFile("src/file.ts", "export const value = true;\n"),
    ]);
    const withoutDetailsRequests: RequestPayload[] = [];
    const withZeroRequests: RequestPayload[] = [];
    const withoutDetails = await runWithCapturedConsole(
        input,
        recordingFetch(withoutDetailsRequests, () => successResponse(0.95)),
    );
    const withZero = await runWithCapturedConsole(
        input,
        recordingFetch(withZeroRequests, () => successResponse(0.95)),
        API_KEY,
        0,
    );

    expect(withoutDetails.outcome).toEqual({ status: "BLOCK", exitCode: 1 });
    expect(withZero.outcome).toEqual(withoutDetails.outcome);
    expect(withoutDetailsRequests).toHaveLength(1);
    expect(withZeroRequests).toHaveLength(1);
    expect(withZeroRequests).toEqual(withoutDetailsRequests);
    expect(withZero.output).toEqual(withoutDetails.output);
});

test("successful project requests send the original whole input once", async () => {
    const files = [
        sourceFile("src/app/page.ts", "export const page = 'page';\n"),
        sourceFile("src/server/index.ts", "export const server = 'server';\n", true),
        sourceFile("package.json", '{"name":"fixture"}\n'),
    ];
    const input = createInput(files);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        recordingFetch(requests, () => successResponse(0.1)),
    );

    expect(captured.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toHaveLength(1);
    expectWholeProjectRequest(requests[0], input);
    expect(requests[0]?.model).toBe("jev-latest");
    expect(Object.keys(requests[0]?.questions ?? {})).toHaveLength(20);
    expect(captured.output.warn).toEqual([]);
});

test("partitioning skips singleton prefixes and keeps direct files and parent subtrees intact", async () => {
    const files = [
        sourceFile(
            'workspace/pkg/app/quoted"file.ts',
            'export const value = "quoted";\n',
        ),
        sourceFile("workspace/pkg/root.ts", "export const root = true;\n", true),
        sourceFile("workspace/pkg/app/deep/child.ts", "export const child = true;\n"),
        sourceFile("workspace/pkg/lib/api.ts", "export const api = true;\n", true),
    ];
    const input = createInput(files);
    const groups = [
        [fileAt(files, 0), fileAt(files, 2)],
        [fileAt(files, 1)],
        [fileAt(files, 3)],
    ];
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        recordingFetch(requests, (_request, index) =>
            index === 0 ? maxTokensResponse() : successResponse(0.1),
        ),
    );

    expect(captured.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toHaveLength(4);
    const initial = requests[0];
    expectWholeProjectRequest(initial, input);
    for (const [index, group] of groups.entries()) {
        const child = requests[index + 1];
        if (!initial || !child) {
            throw new Error(
                "Expected an initial request and all partition requests.",
            );
        }
        expectPartitionRequest(child, initial, group);
        const scope = [
            `Project partition (${group.length} file(s)):`,
            ...group.map((file) => `  ${JSON.stringify(file.path)}`),
        ].join("\n");
        expect(captured.output.all.join("\n")).toContain(scope);
    }
});

test("only an oversized directory child is split again", async () => {
    const files = [
        sourceFile("src/feature/one.ts", "export const one = 1;\n"),
        sourceFile("src/feature/nested/two.ts", "export const two = 2;\n", true),
        sourceFile("src/other/three.ts", "export const three = 3;\n"),
        sourceFile("tools/check.ts", "export const check = true;\n"),
    ];
    const input = createInput(files);
    const sourceFiles = files.slice(0, 3);
    const featureFiles = files.slice(0, 2);
    const otherFiles = [fileAt(files, 2)];
    const toolFiles = [fileAt(files, 3)];
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        recordingFetch(requests, (request) => {
            if (sameFiles(request, files) || sameFiles(request, sourceFiles)) {
                return maxTokensResponse();
            }
            return successResponse(0.1);
        }),
    );

    expect(captured.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toHaveLength(5);
    const initial = requests[0];
    expectWholeProjectRequest(initial, input);
    const childGroups = requests
        .slice(1)
        .map((request) => request.state.review_paths);
    expect(childGroups).toContainEqual(sourceFiles.map((file) => file.path));
    expect(childGroups).toContainEqual(toolFiles.map((file) => file.path));
    expect(childGroups).toContainEqual(featureFiles.map((file) => file.path));
    expect(childGroups).toContainEqual(otherFiles.map((file) => file.path));
    for (const request of requests.slice(1)) {
        const group = [...sourceFiles, ...toolFiles].filter((file) =>
            request.state.review_paths.includes(file.path),
        );
        if (!initial || group.length !== request.state.review_paths.length) {
            throw new Error("A partition request did not map to its original files.");
        }
        expectPartitionRequest(request, initial, group);
    }
});

test("flat nested groups bisect in order and retain a blocking leaf", async () => {
    const files = [
        sourceFile("src/deep/module/first.ts", "export const first = 1;\n", true),
        sourceFile("src/deep/module/second.ts", "export const second = 2;\n"),
        sourceFile("src/deep/module/third.ts", "export const third = 3;\n"),
    ];
    const input = createInput(files);
    const groups = [files.slice(0, 2), files.slice(2)];
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        recordingFetch(requests, (_request, index) => {
            if (index === 0) return maxTokensResponse();
            return successResponse(index === 1 ? 0.95 : 0.1);
        }),
    );

    expect(captured.outcome).toEqual({ status: "BLOCK", exitCode: 1 });
    expect(requests).toHaveLength(3);
    const initial = requests[0];
    expectWholeProjectRequest(initial, input);
    for (const [index, group] of groups.entries()) {
        const child = requests[index + 1];
        if (!initial || !child) {
            throw new Error("Expected both bisected child requests.");
        }
        expectPartitionRequest(child, initial, group);
    }

    expect(captured.output.warn.join("\n")).toMatch(/partition/i);
    expect(captured.output.warn.join("\n")).toMatch(/whole.?project/i);
    expect(captured.output.warn.join("\n")).toMatch(
        /not|instead|partial|subset/i,
    );
    expect(captured.output.error.join("\n")).toContain(
        "BLOCK     F01_SHARED_MUTABLE_STATE: 0.950",
    );
    expect(captured.output.log.join("\n")).toContain("PASS      F01_SHARED_MUTABLE_STATE: 0.100");
    expect(captured.output.log.filter((line) => line === `Model: ${MODEL}`)).toHaveLength(2);
    expect(
        captured.output.log.filter(
            (line) => line === "Evaluation usage: known usage requests=1, known input=7, known output=3 tokens; unknown usage requests=0",
        ),
    ).toHaveLength(2);
    expect(captured.output.log).toContain(
        "Overall evaluation usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=0",
    );
    expect(captured.output.log).toContain(
        "Overall integrity/conformance usage: known usage requests=0, known input=0, known output=0 tokens; unknown usage requests=1",
    );
    expect(captured.output.log).toContain(
        "Overall total provider usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=1",
    );
    expect(
        captured.output.all.filter((line) => line.startsWith("Partition result:")),
    ).toEqual(["Partition result: BLOCK", "Partition result: PASS"]);

    const summary =
        captured.output.all.filter((line) => /partition/i.test(line)).at(-1) ?? "";
    expect(summary).toMatch(/completed/i);
    expect(summary).toMatch(/incomplete/i);
    expect(summary).toMatch(/block/i);
    expect(summary).toContain("2");
    expect(summary).toContain("0");
    expect(summary).toContain("1");
});

test("a single oversized child reports its path and is not retried indefinitely", async () => {
    const files = [
        sourceFile(
            "src/module/too-large.ts",
            "export const oversized = 'keep intact';\n",
        ),
        sourceFile("src/module/okay.ts", "export const okay = true;\n", true),
    ];
    const input = createInput(files);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        recordingFetch(requests, (request) =>
            sameFiles(request, files)
                ? maxTokensResponse()
                : sameFiles(request, [fileAt(files, 0)])
                  ? maxTokensResponse(`input from ${API_KEY} is too large`)
                  : successResponse(0.1),
        ),
    );
    const oversizedFile = fileAt(files, 0);
    const okayFile = fileAt(files, 1);
    const singleFilePath = oversizedFile.path;

    expect(captured.outcome.status).toBe("ERROR");
    expect(captured.outcome.exitCode).toBe(2);

    expect(requests).toHaveLength(3);
    const initial = requests[0];
    expectWholeProjectRequest(initial, input);
    const children = requests.slice(1);
    expect(children.map((request) => request.state.review_paths)).toEqual([
        [oversizedFile.path],
        [okayFile.path],
    ]);
    for (const [index, request] of children.entries()) {
        const file = files[index];
        if (!initial || !file) {
            throw new Error("Expected both single-file partition requests.");
        }
        expectPartitionRequest(request, initial, [file]);
    }
    expect(captured.output.error.join("\n")).toContain(singleFilePath);
    expect(captured.output.error.join("\n")).toContain("Review input exceeds the provider token limit.");
    expect(captured.output.all.join("\n")).toMatch(/incomplete/i);
    expect(captured.output.all.join("\n")).not.toContain(API_KEY);
});

test("oversized flat inputs terminate with an explicit error for every unsplittable file", async () => {
    const files = [
        sourceFile("one.ts", "export const one = 1;\n"),
        sourceFile("two.ts", "export const two = 2;\n"),
        sourceFile("three.ts", "export const three = 3;\n"),
        sourceFile("four.ts", "export const four = 4;\n"),
        sourceFile("five.ts", "export const five = 5;\n"),
    ];

    for (const scenario of [
        { files: files.slice(0, 1), requests: 1 },
        { files, requests: 9 },
    ]) {
        const input = createInput(scenario.files);
        const requests: RequestPayload[] = [];
        const captured = await runWithCapturedConsole(
            input,
            recordingFetch(requests, () => maxTokensResponse()),
        );

        expect(captured.outcome.status).toBe("ERROR");
        expect(captured.outcome.exitCode).toBe(2);
        expect(requests).toHaveLength(scenario.requests);
        expectWholeProjectRequest(requests[0], input);
        expect(
            requests
                .filter((request) => request.state.review_paths.length === 1)
                .flatMap((request) => request.state.project_source ?? []),
        ).toEqual(scenario.files);
        const errors = [
            JSON.stringify(captured.outcome),
            ...captured.output.error,
        ].join("\n");
        for (const file of scenario.files) {
            expect(errors).toContain(file.path);
        }
        expect(errors).toContain(
            "cannot be split further without truncating a file",
        );
        expect(captured.output.log).not.toContain("Partition result: PASS");
    }
});

test.each(["HTTP error", "incomplete response"])("a failed leaf (%s) does not stop later leaves and preserves their scores", async (failure) => {
    const files = [
        sourceFile("src/failed/request.ts", "export const failed = true;\n"),
        sourceFile("src/blocking/rule.ts", "export const blocking = true;\n"),
        sourceFile("src/passing/safe.ts", "export const safe = true;\n"),
    ];
    const input = createInput(files);
    const groups = files.map((file) => [file]);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        recordingFetch(requests, (request) => {
            if (sameFiles(request, files)) return maxTokensResponse();
            if (sameFiles(request, groups[0] ?? [])) {
                if (failure === "incomplete response") {
                    return Response.json({
                        answers: { F01_SHARED_MUTABLE_STATE: { type: "noul", noul: 0.1 } },
                        model: MODEL,
                        usage: { input_tokens: 7, output_tokens: 3 },
                    });
                }
                return Response.json(
                    {
                        detail: {
                            error_type: "invalid_request",
                            message: `leaf request rejected for ${API_KEY}`,
                        },
                    },
                    { status: 400 },
                );
            }
            if (sameFiles(request, groups[1] ?? [])) return successResponse(0.95);
            return successResponse(0.1);
        }),
    );

    expect(captured.outcome.status).toBe("ERROR");
    expect(captured.outcome.exitCode).toBe(2);
    expect(JSON.stringify(captured.outcome)).not.toContain(API_KEY);
    expect(requests).toHaveLength(4);
    const initial = requests[0];
    expectWholeProjectRequest(initial, input);
    expect(requests.slice(1).map((request) => request.state.review_paths)).toEqual(
        groups.map((group) => group.map((file) => file.path)),
    );
    for (const [index, group] of groups.entries()) {
        const child = requests[index + 1];
        if (!initial || !child) {
            throw new Error("Expected all leaf partition requests.");
        }
        expectPartitionRequest(child, initial, group);
    }

    expect(captured.output.log).toContain(
        "Partitioned project review: ERROR; 2 completed, 1 incomplete, 1 BLOCK partition(s).",
    );
    expect(captured.output.log.at(-1)).toBe(
        "Overall total provider usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=2",
    );
    expect(captured.output.all.join("\n")).toContain(fileAt(files, 0).path);
    expect(captured.output.all.join("\n")).not.toContain(API_KEY);
    expect(captured.output.error.join("\n")).toContain(
        "BLOCK     F01_SHARED_MUTABLE_STATE: 0.950",
    );
    expect(captured.output.log.join("\n")).toContain("PASS      F01_SHARED_MUTABLE_STATE: 0.100");
    expect(captured.output.log.filter((line) => line === `Model: ${MODEL}`)).toHaveLength(2);
    expect(
        captured.output.log.filter(
            (line) => line === "Evaluation usage: known usage requests=1, known input=7, known output=3 tokens; unknown usage requests=0",
        ),
    ).toHaveLength(2);
});

test("TypeSafe counts rejected token-limit attempts when project partitions succeed", async () => {
    const files = [
        sourceFile("src/one.ts", "export const one = 1;\n"),
        sourceFile("lib/two.ts", "export const two = 2;\n"),
    ];
    const input = createInput(files);
    const requests: RequestPayload[] = [];
    const captured = await runWithCapturedConsole(
        input,
        recordingFetch(requests, (_request, requestIndex) =>
            requestIndex === 0 ? maxTokensResponse() : successResponse(0.1),
        ),
    );

    expect(captured.outcome).toEqual({ status: "PASS", exitCode: 0 });
    expect(requests).toHaveLength(3);
    expect(captured.output.log.slice(-3)).toEqual([
        "Overall evaluation usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=0",
        "Overall integrity/conformance usage: known usage requests=0, known input=0, known output=0 tokens; unknown usage requests=1",
        "Overall total provider usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=1",
    ]);
});

test("only an exact project max-token API error starts partitioning", async () => {
    const files = [
        sourceFile("src/one.ts", "export const one = 1;\n"),
        sourceFile("lib/two.ts", "export const two = 2;\n"),
    ];
    const input = createInput(files);
    const cases = [
        {
            name: "a different 400 error type",
            respond: () =>
                Response.json(
                    { detail: { error_type: "invalid_request" } },
                    { status: 400 },
                ),
        },
        {
            name: "a malformed JSON body containing the code",
            respond: () =>
                new Response("max_tokens_exceeded", {
                    status: 400,
                    headers: { "content-type": "application/json" },
                }),
        },
        {
            name: "a string detail containing the code",
            respond: () =>
                Response.json({ detail: "max_tokens_exceeded" }, { status: 400 }),
        },
        {
            name: "a malformed error_type field",
            respond: () =>
                Response.json(
                    { detail: { error_type: { value: "max_tokens_exceeded" } } },
                    { status: 400 },
                ),
        },
        {
            name: "a null detail field",
            respond: () => Response.json({ detail: null }, { status: 400 }),
        },
        {
            name: "a 401 with the matching error_type",
            respond: () =>
                Response.json(
                    { detail: { error_type: "max_tokens_exceeded" } },
                    { status: 401 },
                ),
        },
    ];

    for (const scenario of cases) {
        const requests: RequestPayload[] = [];
        const captured = await runWithCapturedConsole(
            input,
            recordingFetch(requests, scenario.respond),
        );

        expect(captured.outcome.status).toBe("ERROR");
        expect(captured.outcome.exitCode).toBe(2);
        expect(requests).toHaveLength(1);
        expectWholeProjectRequest(requests[0], input);
        expect(captured.output.warn.join("\n")).not.toMatch(/partition/i);
    }
});

test("diff, staged, and working-tree limit errors never partition", async () => {
    const files = [
        sourceFile("src/one.ts", "export const one = 1;\n"),
        sourceFile("lib/two.ts", "export const two = 2;\n"),
    ];

    const sources = ["diff", "staged", "working-tree"] satisfies ReviewSourceName[];
    for (const source of sources) {
        const input = createInput(files, source);
        const requests: RequestPayload[] = [];
        const captured = await runWithCapturedConsole(
            input,
            recordingFetch(requests, () => maxTokensResponse()),
        );

        expect(captured.outcome.status).toBe("ERROR");
        expect(captured.outcome.exitCode).toBe(2);
        expect(requests).toHaveLength(1);
        expect(requests[0]?.state.review_source).toBe(source);
        expect(requests[0]?.state.review_paths).toEqual(input.reviewablePaths);
        expect(requests[0]?.state).not.toHaveProperty("review_scope");
        expect(requests[0]?.state.project_source).toBeUndefined();
        expect(requests[0]?.state.git_diff).toBe(input.diff);
        expect(captured.output.warn.join("\n")).not.toMatch(/partition/i);
    }
});
