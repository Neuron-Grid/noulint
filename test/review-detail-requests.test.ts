import { expect, test } from "bun:test";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import type {
    ReviewDetailTarget as AuditDetailTarget,
    ReviewDetailScope,
} from "@/src/audit/details/model.ts";
import type { ReviewResult } from "@/src/audit/evaluation-result.ts";
import type {
    ReviewFileContext,
    ReviewInput,
    ReviewSourceName,
} from "@/src/audit/input.ts";
import type { NoulQuestion } from "@/src/audit/questions.ts";
import { evaluateReviewDetails } from "@/src/engine/details.ts";
import type {
    ReviewDetailResult,
    ReviewDetailTarget,
} from "@/src/reporting/detail-model.ts";
import { selectDetailTargets } from "@/src/reporting/detail-selection.ts";
import { printReviewDetails } from "@/src/reporting/output.ts";
import { createReviewRequest } from "@/src/review/client.ts";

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
    questions: Record<string, NoulQuestion>;
};

type RequestHandler = (
    request: RequestPayload,
    requestIndex: number,
) => Response | Promise<Response>;

type InputOptions = {
    diff?: string;
    changedPaths?: string[];
    reviewablePaths?: string[];
};

const API_KEY = "detail-test-api-key";
const MODEL = "jev-1.13.0";
const DETAIL_FOCUS_POLICY =
    "For each detail question, evaluate only its explicitly identified candidate as a possible location; use the complete supplied review input as context, not as additional location evidence. For change inputs, count a violation only when the supplied change introduces or materially worsens it; do not count pre-existing untouched code.";

const createInput = (
    source: ReviewSourceName,
    sourceContext: ReviewFileContext[],
    options: InputOptions = {},
): ReviewInput => {
    const sourcePaths = sourceContext.map(({ path }) => path);

    return {
        source,
        labels: {
            change: source === "project" ? "project source" : source,
            noChanges: "No changes.",
            noReviewableChanges: "No reviewable source.",
            noDiff: "No diff.",
        },
        changedPaths: options.changedPaths ?? sourcePaths,
        reviewablePaths: options.reviewablePaths ?? sourcePaths,
        diff: options.diff ?? "",
        sourceContext,
        skippedSensitive: [],
        skippedGenerated: [],
        skippedUnsupported: [],
    };
};

const createScope = (
    input: ReviewInput,
    answers: ReviewResult["answers"],
    index = 1,
    partitioned = false,
): ReviewDetailScope => ({
    index,
    input,
    result: {
        answers,
        model: "original-review-model",
        usage: { input_tokens: 3, output_tokens: 2 },
    },
    partitioned,
});

const parseRequest = (init?: RequestInit) => {
    const request: RequestPayload = JSON.parse(String(init?.body));
    return request;
};

const createRequest = (
    requests: RequestPayload[],
    respond: RequestHandler,
): ReturnType<typeof createReviewRequest> => {
    const fetch: Fetch = async (_input, init) => {
        const request = parseRequest(init);
        requests.push(request);
        return respond(request, requests.length - 1);
    };

    return createReviewRequest({ apiKey: API_KEY, fetch });
};

const successResponse = (request: RequestPayload, probability: number) =>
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

const evaluateScope = async (
    input: ReviewInput,
    answers: ReviewResult["answers"],
    respond: RequestHandler,
) => {
    const scope = createScope(input, answers);
    const selection = selectDetailTargets([scope], "all");
    const requests: RequestPayload[] = [];
    const request = createRequest(requests, respond);
    const results = await evaluateReviewDetails(selection.targets, request);
    return { selection, requests, results };
};

const questionText = (request: RequestPayload, id: string) => {
    const question = request.questions[id];
    if (!question || typeof question.instructions !== "string") {
        throw new Error(`Missing text question ${id}.`);
    }
    return question.instructions;
};

const questionFor = (request: RequestPayload, id: string) => {
    const question = Object.entries(request.questions).find(
        ([questionId]) => questionId === id,
    )?.[1];
    if (question === undefined) throw new Error(`Missing question ${id}.`);
    return question;
};

const createTwoCandidateDetailRun = async () => {
    const diff = [
        "diff --git a/src/change.ts b/src/change.ts",
        "index 1111111..2222222 100644",
        "--- a/src/change.ts",
        "+++ b/src/change.ts",
        "@@ -3 +3 @@",
        "-old one",
        "+new one",
        "@@ -10 +10 @@",
        "-old final",
        "+new final",
        "",
    ].join("\n");
    const input = createInput(
        "diff",
        [
            {
                path: "src/change.ts",
                content: "export const changed = true;\n",
                truncated: false,
            },
            {
                path: "src/context.ts",
                content: "const contextOnly = true;\n",
                truncated: false,
            },
        ],
        {
            diff,
            changedPaths: ["src/change.ts"],
            reviewablePaths: ["src/change.ts", "src/context.ts"],
        },
    );
    const scope = createScope(input, {
        F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
    });
    const selection = selectDetailTargets([scope], "all");
    const requests: RequestPayload[] = [];
    const request = createRequest(requests, () =>
        Response.json({
            answers: {
                "F01_SHARED_MUTABLE_STATE:c2": { type: "noul", noul: 0.94 },
                "F01_SHARED_MUTABLE_STATE:c1": { type: "noul", noul: 0.2 },
            },
            model: MODEL,
            usage: { input_tokens: 7, output_tokens: 3 },
        }),
    );

    const results = await evaluateReviewDetails(selection.targets, request);
    const requestPayload = requests[0];
    const result = results[0];
    if (!requestPayload || !result) {
        throw new Error("Expected one detail request and result.");
    }

    return {
        diff,
        input,
        selection,
        requestPayload,
        results,
    };
};

const expectTwoCandidateRequest = (
    input: ReviewInput,
    diff: string,
    requestPayload: RequestPayload,
) => {
    expect(Object.keys(requestPayload.questions)).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
        "F01_SHARED_MUTABLE_STATE:c2",
    ]);
    expect(
        questionFor(requestPayload, "F01_SHARED_MUTABLE_STATE:c1").criteria,
    ).toEqual({
        true: "This candidate shows that the supplied change introduced or materially worsened the original violation at the stated location.",
        false: "This candidate does not show that the supplied change introduced or materially worsened the original violation at the stated location.",
    });
    expect(requestPayload.state.source_context).toEqual(input.sourceContext);
    expect(requestPayload.state.git_diff).toBe(diff);
    expect(requestPayload.state.review_paths).toEqual([
        "src/change.ts",
        "src/context.ts",
    ]);
    expect(requestPayload.state.evaluation_policy).toContain(
        DETAIL_FOCUS_POLICY,
    );
    expect(
        questionText(requestPayload, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain(
        "Original review question:\nDoes the supplied change introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?",
    );
    expect(
        questionText(requestPayload, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain(
        "Evaluate only candidate c1 as a possible location of this violation.",
    );
    expect(
        questionText(requestPayload, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain('"src/change.ts" (old, lines 3-3)');
    expect(
        questionText(requestPayload, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain('"src/change.ts" (new, lines 3-3)');
    expect(
        questionText(requestPayload, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain("-old one\n+new one");
    expect(
        questionText(requestPayload, "F01_SHARED_MUTABLE_STATE:c2"),
    ).toContain('"src/change.ts" (old, lines 10-10)');
    expect(
        questionText(requestPayload, "F01_SHARED_MUTABLE_STATE:c2"),
    ).toContain("-old final\n+new final");
};

const expectTwoCandidateResults = (
    result: NonNullable<
        Awaited<
            ReturnType<typeof createTwoCandidateDetailRun>
        >["results"][number]
    >,
) => {
    expect(result.question).toBe(
        "Does the supplied change introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?",
    );
    expect(result.target.row.status).toBe("WARN");
    expect(result.status).toBe("located");
    expect(result.locations).toEqual([
        {
            candidate: {
                id: "c1",
                locations: [
                    {
                        path: "src/change.ts",
                        side: "old",
                        startLine: 3,
                        endLine: 3,
                    },
                    {
                        path: "src/change.ts",
                        side: "new",
                        startLine: 3,
                        endLine: 3,
                    },
                ],
                content: "-old one\n+new one",
            },
            probability: 0.2,
            status: "PASS",
        },
        {
            candidate: {
                id: "c2",
                locations: [
                    {
                        path: "src/change.ts",
                        side: "old",
                        startLine: 10,
                        endLine: 10,
                    },
                    {
                        path: "src/change.ts",
                        side: "new",
                        startLine: 10,
                        endLine: 10,
                    },
                ],
                content: "-old final\n+new final",
            },
            probability: 0.94,
            status: "BLOCK",
        },
    ]);
};

const expectPrintedTwoCandidateResults = (
    result: NonNullable<
        Awaited<
            ReturnType<typeof createTwoCandidateDetailRun>
        >["results"][number]
    >,
    output: string[],
    selection: ReturnType<typeof selectDetailTargets>,
) => {
    printReviewDetails([result], selection, ({ message }) =>
        output.push(message),
    );
    expect(output).toContain(
        "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.800",
    );
    expect(output).toContain(
        'Related candidate: "src/change.ts":10-10 (old index)',
    );
    expect(output).toContain("  Local result: BLOCK; p=0.940");
    expect(output).not.toContain("const contextOnly = true;");
    expect(result.target.row.status).toBe("WARN");
};

test("detail answers map by question ID and keep original review status separate", async () => {
    const run = await createTwoCandidateDetailRun();
    const result = run.results[0];
    if (result === undefined) throw new Error("Expected a detail result.");
    const output: string[] = [];
    expectTwoCandidateRequest(run.input, run.diff, run.requestPayload);
    expectTwoCandidateResults(result);
    expectPrintedTwoCandidateResults(result, output, run.selection);
    const target = run.selection.targets[0];
    if (target === undefined) throw new Error("Expected a detail target.");
    expect(result.target).toBe(target);
});

test("keeps planned 16-question batches, retries the same failed batch, and stops later batches", async () => {
    const content = Array.from(
        { length: 785 },
        (_, index) => `line ${index + 1}\n`,
    ).join("");
    const input = createInput("project", [
        { path: "src/large.ts", content, truncated: false },
    ]);
    const scope = createScope(input, {
        F01_SHARED_MUTABLE_STATE: { noul: 0.95 },
        F02_MUTATION_SCOPE: { noul: 0.85 },
        F03_EFFECT_SEPARATION: { noul: 0.75 },
    });
    const selection = selectDetailTargets([scope], "all");
    const requests: RequestPayload[] = [];
    const request = createRequest(requests, (payload, requestIndex) => {
        if (requestIndex > 0) {
            return Response.json(
                {
                    detail: {
                        error_type: "max_tokens_exceeded",
                        message: "private api failure marker",
                    },
                },
                { status: 400 },
            );
        }
        return successResponse(payload, 0.85);
    });

    const results = await evaluateReviewDetails(selection.targets, request);

    expect(selection.targets.map(({ row }) => row.rule)).toEqual([
        "F01_SHARED_MUTABLE_STATE",
        "F02_MUTATION_SCOPE",
        "F03_EFFECT_SEPARATION",
    ]);
    expect(requests).toHaveLength(5);
    expect(Object.keys(requests[0]?.questions ?? {})).toHaveLength(16);
    expect(requests.slice(2)).toEqual(Array(3).fill(requests[1]));
    for (const payload of requests.slice(0, 2)) {
        expect(payload.state.project_source).toEqual(input.sourceContext);
        expect(payload.state.project_source?.[0]?.content).toBe(content);
        expect(payload.state.evaluation_policy).toContain(DETAIL_FOCUS_POLICY);
    }
    expect(Object.keys(requests[1]?.questions ?? {})).toHaveLength(16);
    expect(
        results.map(({ status, locations }) => [status, locations.length]),
    ).toEqual([
        ["error", 16],
        ["error", 0],
        ["error", 0],
    ]);

    const output: string[] = [];
    printReviewDetails(results, selection, ({ message }) =>
        output.push(message),
    );
    expect(output.join("\n")).not.toContain("private api failure marker");
    expect(output).toContain(
        "Local detail API failed; raw error details are omitted.",
    );
    expect(results).toHaveLength(3);
    expect(results[0]).not.toHaveProperty("error");
});

test("a singleton token-limit failure retries four times without another batch", async () => {
    const input = createInput("project", [
        {
            path: "src/file.ts",
            content: "const value = 1;\n",
            truncated: false,
        },
    ]);
    const { requests, results } = await evaluateScope(
        input,
        { F01_SHARED_MUTABLE_STATE: { noul: 0.8 } },
        () =>
            Response.json(
                { detail: { error_type: "max_tokens_exceeded" } },
                { status: 400 },
            ),
    );

    expect(requests).toHaveLength(4);
    expect(requests).toEqual(Array(4).fill(requests[0]));
    expect(Object.keys(requests[0]?.questions ?? {})).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
    ]);
    expect(results[0]?.status).toBe("error");
    expect(results[0]?.locations).toEqual([]);
});

const invalidResponseCases: Array<{
    name: string;
    respond: RequestHandler;
}> = [
    {
        name: "missing answer IDs",
        respond: () =>
            Response.json({
                answers: {},
                model: MODEL,
                usage: { input_tokens: 1, output_tokens: 1 },
            }),
    },
    {
        name: "unknown answer IDs",
        respond: () =>
            Response.json({
                answers: {
                    UNREQUESTED: { type: "noul", noul: 0.8 },
                },
                model: MODEL,
                usage: { input_tokens: 1, output_tokens: 1 },
            }),
    },
    {
        name: "a non-Noul answer type",
        respond: () =>
            Response.json({
                answers: {
                    "F01_SHARED_MUTABLE_STATE:c1": {
                        type: "choice",
                        choice: "yes",
                        confidence: 0.8,
                        probabilities: { yes: 0.8 },
                    },
                },
                model: MODEL,
                usage: { input_tokens: 1, output_tokens: 1 },
            }),
    },
    {
        name: "a probability outside the inclusive range",
        respond: () =>
            Response.json({
                answers: {
                    "F01_SHARED_MUTABLE_STATE:c1": {
                        type: "noul",
                        noul: 1.01,
                    },
                },
                model: MODEL,
                usage: { input_tokens: 1, output_tokens: 1 },
            }),
    },
    {
        name: "a non-finite probability parsed from JSON",
        respond: () =>
            new Response(
                '{"answers":{"F01_SHARED_MUTABLE_STATE:c1":{"type":"noul","noul":1e400}},"model":"jev-1.13.0","usage":{"input_tokens":1,"output_tokens":1}}',
                { headers: { "content-type": "application/json" } },
            ),
    },
];

for (const scenario of invalidResponseCases) {
    test(`invalid detail response with ${scenario.name} becomes an error`, async () => {
        const input = createInput("project", [
            {
                path: "src/file.ts",
                content: "const value = 1;\n",
                truncated: false,
            },
        ]);
        const { requests, results } = await evaluateScope(
            input,
            { F01_SHARED_MUTABLE_STATE: { noul: 0.8 } },
            scenario.respond,
        );
        const result = results[0];
        if (!result) {
            throw new Error("Expected one detail result.");
        }

        expect(requests).toHaveLength(4);
        expect(result.status).toBe("error");
        expect(result.locations).toEqual([]);
        expect(result).not.toHaveProperty("error");
    });
}

test("duplicate generated question IDs are errors and are not associated", async () => {
    const input = createInput("project", [
        {
            path: "src/file.ts",
            content: "const value = 1;\n",
            truncated: false,
        },
    ]);
    const scope = createScope(input, {
        F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
    });
    const selection = selectDetailTargets([scope], "all");
    const target = selection.targets[0];
    if (!target) {
        throw new Error("Expected the non-PASS target.");
    }
    const requests: RequestPayload[] = [];
    const request = createRequest(requests, (payload) =>
        successResponse(payload, 0.9),
    );

    const results = await evaluateReviewDetails([target, target], request);

    expect(requests).toEqual([]);
    expect(results).toHaveLength(2);
    expect(results.map(({ status }) => status)).toEqual(["error", "error"]);
    expect(results.map(({ locations }) => locations)).toEqual([[], []]);
});

test("engine accepts domain-only detail targets and preserves their references", async () => {
    const input = createInput("project", [
        {
            path: "src/file.ts",
            content: "const value = 1;\n",
            truncated: false,
        },
    ]);
    const scope = createScope(input, {
        F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
    });
    const target = {
        scope,
        row: {
            rule: "F01_SHARED_MUTABLE_STATE",
            probability: 0.8,
            status: "WARN",
        },
    } satisfies AuditDetailTarget;
    const requests: RequestPayload[] = [];
    const request = createRequest(requests, (payload) =>
        successResponse(payload, 0.9),
    );

    const results = await evaluateReviewDetails([target], request);

    expect(requests).toHaveLength(1);
    expect(results[0]?.target).toBe(target);
    expect(results[0]?.target.row).not.toHaveProperty("channel");
});

const expectMissingCandidateOutcomes = (
    requestPayload: RequestPayload,
    results: readonly ReviewDetailResult<ReviewDetailTarget>[],
    selection: ReturnType<typeof selectDetailTargets>,
) => {
    expect(requestPayload.state.review_source).toBe("project");
    expect(
        questionFor(requestPayload, "F01_SHARED_MUTABLE_STATE:c1").criteria,
    ).toEqual({
        true: "This candidate contains concrete evidence of the original violation at the stated location.",
        false: "This candidate does not contain concrete evidence of the original violation at the stated location.",
    });
    expect(
        questionText(requestPayload, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain(
        "Original review question:\nDoes the supplied project source introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?",
    );
    expect(
        results.map(({ status, unsupported }) => [status, unsupported]),
    ).toEqual([
        ["unlocated", false],
        ["unsupported", true],
        ["unlocated", false],
    ]);
    expect(results[0]?.locations[0]?.probability).toBe(0.2);
    expect(results[0]?.locations[0]?.status).toBe("PASS");
    const output: string[] = [];
    printReviewDetails(results, selection, ({ message }) =>
        output.push(message),
    );
    expect(output).not.toContain(
        "Warning: Relationships across partitions are omitted.",
    );
    expect(output).toContain(
        "Location status: unsupported input; no related location was identified.",
    );
    expect(output.join("\n")).not.toContain(
        'const projectOnly = "do not print";',
    );
};

test("PASS and missing candidates remain unlocated or unsupported", async () => {
    const completeInput = createInput("project", [
        {
            path: "src/clean.ts",
            content: 'const projectOnly = "do not print";\n',
            truncated: false,
        },
    ]);
    const unsupportedInput = createInput("project", [
        { path: "src/truncated.ts", content: "", truncated: true },
    ]);
    const emptyInput = createInput("project", []);
    const scopes = [
        createScope(completeInput, {
            F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
        }),
        createScope(
            unsupportedInput,
            { F01_SHARED_MUTABLE_STATE: { noul: 0.8 } },
            2,
        ),
        createScope(
            emptyInput,
            {
                F01_SHARED_MUTABLE_STATE: { noul: 0.8 },
            },
            3,
        ),
    ];
    const selection = selectDetailTargets(scopes, "all");
    const requests: RequestPayload[] = [];
    const request = createRequest(requests, (payload) =>
        successResponse(payload, 0.2),
    );

    const results = await evaluateReviewDetails(selection.targets, request);

    expect(requests).toHaveLength(1);
    const requestPayload = requests[0];
    if (!requestPayload) {
        throw new Error("Expected a request for the complete project source.");
    }
    expectMissingCandidateOutcomes(requestPayload, results, selection);
});
