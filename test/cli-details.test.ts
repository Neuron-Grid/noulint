import { expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "@/src/cli/cli.ts";
import type { ReviewOutcome } from "@/src/review/review.ts";
import { runReview } from "@/src/review/review.ts";
import type { NoulQuestion } from "@/src/type/review/request.ts";
import type { ReviewFileContext } from "@/src/type/review/source.ts";
import { withoutApiCredentials } from "@/test/cli-test-helpers.ts";
import { runGit, withTemporaryRepository } from "@/test/git-test-helpers.ts";

const PROJECT_ROOT = join(import.meta.dir, "..");
const API_KEY = "cli-details-test-key";
const API_URL = "https://api.typesafe.ai/v1/systemone";
const MODEL = "jev-1.13.0";
const PRIVATE_CODE = "DETAIL_PRIVATE_CODE_SENTINEL";
const PRIVATE_STATE = "DETAIL_PRIVATE_STATE_SENTINEL";

const FULL_QUESTIONS = {
    F01_SHARED_MUTABLE_STATE:
        "Does the supplied change introduce mutable state that is shared across multiple functions, objects, components, threads, tasks, or execution contexts when that sharing is not reasonably necessary?",
    F02_MUTATION_SCOPE:
        "Does the supplied change allow mutable state to live, escape, or propagate beyond the narrowest scope reasonably required for the operation?",
    F03_EFFECT_SEPARATION:
        "Does the supplied change unnecessarily mix external side effects such as I/O, network access, persistence, filesystem operations, logging, process interaction, or external mutation with computation that could reasonably remain independent of those effects?",
} as const;

const THREE_NON_PASS_ANSWERS = {
    F01_SHARED_MUTABLE_STATE: 0.84,
    F02_MUTATION_SCOPE: 0.78,
    F03_EFFECT_SEPARATION: 0.95,
    F04_EFFECT_LOCALITY: 0.2,
} as const;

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

type CapturedRequest = {
    url: string;
    authorization: string;
    body: string;
    payload: RequestPayload;
};

type OutputChannel = "log" | "warn" | "error";

type CapturedOutput = Record<OutputChannel, string[]> & { all: string[] };

type MainRun = {
    outcomes: ReviewOutcome[];
    requests: CapturedRequest[];
    output: CapturedOutput;
};

type MainScenario = { args: readonly string[] };
type ResponseOptions = {
    baseline?: Readonly<Record<string, number>>;
    detail?: number;
};
type ResponseHandler = (
    request: RequestPayload,
    requestIndex: number,
) => Response | Promise<Response>;

const testEnvironment = (): NodeJS.ProcessEnv => ({
    ...withoutApiCredentials(process.env),
    TYPESAFE_API_KEY: API_KEY,
});

const argsFor = (cwd: string, ...options: string[]) => [
    "--cwd",
    cwd,
    ...options,
];

const changeTrackedFile = (
    cwd: string,
    content = "export const tracked = 2;\n",
) => {
    writeFileSync(join(cwd, "tracked.ts"), content);
};

const reviewResponse = (
    request: RequestPayload,
    { baseline = {}, detail = 0.2 }: ResponseOptions = {},
) => {
    const answers = Object.fromEntries(
        Object.keys(request.questions).map(
            (id) =>
                [
                    id,
                    {
                        type: "noul" as const,
                        noul: id.includes(":") ? detail : (baseline[id] ?? 0.2),
                    },
                ] as const,
        ),
    );

    return Response.json({
        answers,
        model: MODEL,
        usage: { input_tokens: 7, output_tokens: 3 },
    });
};

const captureMainScenarios = (
    _cwd: string,
    scenarios: readonly MainScenario[],
    respond: ResponseHandler,
): Promise<MainRun> => {
    const requests: CapturedRequest[] = [];
    const output: CapturedOutput = {
        log: [],
        warn: [],
        error: [],
        all: [],
    };
    const recordOutput = (channel: OutputChannel, message: unknown) => {
        const line = String(message);
        output[channel].push(line);
        output.all.push(line);
    };
    const log = spyOn(console, "log").mockImplementation((message) =>
        recordOutput("log", message),
    );
    const warn = spyOn(console, "warn").mockImplementation((message) =>
        recordOutput("warn", message),
    );
    const error = spyOn(console, "error").mockImplementation((message) =>
        recordOutput("error", message),
    );
    const fetchImplementation = Object.assign(
        async (
            input: Parameters<typeof globalThis.fetch>[0],
            init?: Parameters<typeof globalThis.fetch>[1],
        ) => {
            const body = String(init?.body);
            const payload: RequestPayload = JSON.parse(body);
            const requestIndex = requests.length;
            requests.push({
                url: String(input),
                authorization:
                    new Headers(init?.headers).get("authorization") ?? "",
                body,
                payload,
            });
            return respond(payload, requestIndex);
        },
        { preconnect: globalThis.fetch.preconnect },
    );
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
        fetchImplementation,
    );

    const pending = Promise.all(
        scenarios.map(({ args }) =>
            main(args, PROJECT_ROOT, runReview, testEnvironment()),
        ),
    );

    return pending
        .then((outcomes) => ({ outcomes, requests, output }))
        .finally(() => {
            fetch.mockRestore();
            log.mockRestore();
            warn.mockRestore();
            error.mockRestore();
        });
};

const callAt = (run: MainRun, index: number): CapturedRequest => {
    const call = run.requests[index];
    if (!call) {
        throw new Error(`Expected HTTP request ${index + 1}.`);
    }
    return call;
};

const questionInstructions = (request: RequestPayload, id: string) => {
    const question = request.questions[id];
    if (!question || typeof question.instructions !== "string") {
        throw new Error(`Expected text question ${id}.`);
    }
    return question.instructions;
};

const expectThreeNonPassDetails = async (detailOptions: readonly string[]) => {
    const run = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, ...detailOptions) }],
            (request) =>
                reviewResponse(request, {
                    baseline: THREE_NON_PASS_ANSWERS,
                    detail: 0.84,
                }),
        );
    });

    expect(run.outcomes).toEqual([{ status: "BLOCK", exitCode: 1 }]);
    expect(run.requests).toHaveLength(2);
    expect(
        run.requests.map(({ url, authorization }) => [url, authorization]),
    ).toEqual([
        [API_URL, `Bearer ${API_KEY}`],
        [API_URL, `Bearer ${API_KEY}`],
    ]);

    const baseline = callAt(run, 0).payload;
    const detail = callAt(run, 1).payload;
    expect(baseline.state.review_source).toBe("diff");
    expect(baseline.state.git_diff).toContain(
        "diff --git a/tracked.ts b/tracked.ts",
    );
    expect(Object.keys(detail.questions)).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
        "F02_MUTATION_SCOPE:c1",
        "F03_EFFECT_SEPARATION:c1",
    ]);
    for (const [rule, question] of Object.entries(FULL_QUESTIONS)) {
        expect(questionInstructions(detail, `${rule}:c1`)).toContain(
            `Original review question:\n${question}`,
        );
    }

    expect(
        run.output.all.filter((line) => line.startsWith("Original:")),
    ).toEqual([
        "Original: BLOCK F03_EFFECT_SEPARATION; p=0.950",
        "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.840",
        "Original: WARN F02_MUTATION_SCOPE; p=0.780",
    ]);
    expect(
        run.output.log.filter((line) => line.startsWith("Question:")),
    ).toEqual([
        `Question: ${FULL_QUESTIONS.F03_EFFECT_SEPARATION}`,
        `Question: ${FULL_QUESTIONS.F01_SHARED_MUTABLE_STATE}`,
        `Question: ${FULL_QUESTIONS.F02_MUTATION_SCOPE}`,
    ]);
    expect(
        run.output.log.filter((line) => line.startsWith("Related candidate:")),
    ).toEqual([
        'Related candidate: "tracked.ts":1-1 (old index)',
        'Related candidate: "tracked.ts":1-1 (new working tree)',
        'Related candidate: "tracked.ts":1-1 (old index)',
        'Related candidate: "tracked.ts":1-1 (new working tree)',
        'Related candidate: "tracked.ts":1-1 (old index)',
        'Related candidate: "tracked.ts":1-1 (new working tree)',
    ]);
    expect(
        run.output.log.filter((line) => line.startsWith("  Local result:")),
    ).toEqual([
        "  Local result: WARN; p=0.840",
        "  Local result: WARN; p=0.840",
        "  Local result: WARN; p=0.840",
    ]);
    expect(run.output.all).toContain("PASS      F04_EFFECT_LOCALITY: 0.200");
    expect(run.output.all.some((line) => line.includes("Original: PASS"))).toBe(
        false,
    );
    expect(run.output.log).toContain(
        "Details: 3 selected / 3 eligible; 0 omitted by count.",
    );
    expect(run.output.log.slice(-3)).toEqual([
        "Overall evaluation usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=0",
        "Overall integrity/conformance usage: known usage requests=0, known input=0, known output=0 tokens; unknown usage requests=0",
        "Overall total provider usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=0",
    ]);
};

for (const [label, detailOptions] of [
    ["--details 3", ["--details", "3"]],
    ["--details=all", ["--details=all"]],
] as const) {
    test(`main runs the real detail pipeline for three non-PASS judgments with ${label}`, async () => {
        await expectThreeNonPassDetails(detailOptions);
    });
}

test("a numeric limit selects only the highest judgment and counts omitted ones", async () => {
    const run = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=1") }],
            (request) =>
                reviewResponse(request, {
                    baseline: THREE_NON_PASS_ANSWERS,
                    detail: 0.84,
                }),
        );
    });

    expect(run.outcomes).toEqual([{ status: "BLOCK", exitCode: 1 }]);
    expect(run.requests).toHaveLength(2);
    expect(Object.keys(callAt(run, 1).payload.questions)).toEqual([
        "F03_EFFECT_SEPARATION:c1",
    ]);
    expect(
        run.output.all.filter((line) => line.startsWith("Original:")),
    ).toEqual(["Original: BLOCK F03_EFFECT_SEPARATION; p=0.950"]);
    expect(run.output.log).toContain(
        "Details: 1 selected / 3 eligible; 2 omitted by count.",
    );
});

test("zero details preserves baseline output and request while local findings do not change the gate", async () => {
    const run = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd) }, { args: argsFor(cwd, "--details", "0") }],
            (request) =>
                reviewResponse(request, {
                    baseline: { F01_SHARED_MUTABLE_STATE: 0.8 },
                }),
        );
    });

    expect(run.outcomes).toEqual([
        { status: "PASS", exitCode: 0 },
        { status: "PASS", exitCode: 0 },
    ]);
    expect(run.requests).toHaveLength(2);
    expect(callAt(run, 0).body).toBe(callAt(run, 1).body);
    expect(
        run.requests.map(({ url, authorization }) => [url, authorization]),
    ).toEqual([
        [API_URL, `Bearer ${API_KEY}`],
        [API_URL, `Bearer ${API_KEY}`],
    ]);
    expect(run.output.warn).toEqual([
        "WARN      F01_SHARED_MUTABLE_STATE: 0.800",
        "WARN      F01_SHARED_MUTABLE_STATE: 0.800",
    ]);
    const reports: string[][] = [];
    let report: string[] = [];
    for (const line of run.output.log) {
        report.push(line);
        if (line.startsWith("Total provider usage:")) {
            reports.push(report);
            report = [];
        }
    }
    expect(report).toEqual([]);
    expect(reports).toHaveLength(2);
    expect(reports[0]).toEqual(reports[1]);
    expect(reports[0]).toContain("Model: jev-1.13.0");
    expect(reports[0]).toContain(
        "Evaluation usage: known usage requests=1, known input=7, known output=3 tokens; unknown usage requests=0",
    );
    expect(reports[0]).toContain(
        "Integrity/conformance usage: known usage requests=0, known input=0, known output=0 tokens; unknown usage requests=0",
    );
    expect(reports[0]).toContain(
        "Total provider usage: known usage requests=1, known input=7, known output=3 tokens; unknown usage requests=0",
    );
    expect(run.output.all.some((line) => line.startsWith("DETAIL "))).toBe(
        false,
    );
    expect(run.output.all.some((line) => line.startsWith("Details:"))).toBe(
        false,
    );
});

test("a local BLOCK does not turn a usual WARN into a failing gate", async () => {
    const run = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=all") }],
            (request) =>
                reviewResponse(request, {
                    baseline: { F01_SHARED_MUTABLE_STATE: 0.8 },
                    detail: 0.95,
                }),
        );
    });

    expect(run.outcomes).toEqual([{ status: "PASS", exitCode: 0 }]);
    expect(run.requests).toHaveLength(2);
    expect(run.output.warn).toContain(
        "WARN      F01_SHARED_MUTABLE_STATE: 0.800",
    );
    expect(run.output.all).toContain(
        "Original: WARN F01_SHARED_MUTABLE_STATE; p=0.800",
    );
    expect(run.output.log).toContain("  Local result: BLOCK; p=0.950");
    expect(run.output.log).toContain(
        "Overall evaluation usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=0",
    );
    expect(run.output.log).toContain(
        "Overall total provider usage: known usage requests=2, known input=14, known output=6 tokens; unknown usage requests=0",
    );
});

test("a local PASS does not clear a usual BLOCK", async () => {
    const run = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=all") }],
            (request) =>
                reviewResponse(request, {
                    baseline: { F01_SHARED_MUTABLE_STATE: 0.95 },
                    detail: 0.2,
                }),
        );
    });

    expect(run.outcomes).toEqual([{ status: "BLOCK", exitCode: 1 }]);
    expect(run.requests).toHaveLength(2);
    expect(run.output.error).toContain(
        "BLOCK     F01_SHARED_MUTABLE_STATE: 0.950",
    );
    expect(run.output.all).toContain(
        "Original: BLOCK F01_SHARED_MUTABLE_STATE; p=0.950",
    );
    expect(run.output.warn).toContain(
        "Location status: no related location was identified.",
    );
    expect(
        run.output.log.some((line) => line.startsWith("  Local result:")),
    ).toBe(false);
});

test("main rejects a few invalid detail forms before HTTP", async () => {
    const invalidScenarios = [
        { args: ["--details"], message: "--details requires a value." },
        {
            args: ["--details=1.5"],
            message: "--details requires a non-negative safe integer or all.",
        },
        {
            args: ["--details", "0", "--details=all"],
            message: "Specify --details only once.",
        },
    ] as const;
    const run = await captureMainScenarios(
        PROJECT_ROOT,
        invalidScenarios,
        () => {
            throw new Error("Invalid CLI input must not reach HTTP.");
        },
    );

    expect(run.outcomes).toEqual(
        invalidScenarios.map(({ message }) => ({
            status: "ERROR",
            exitCode: 2,
            message,
        })),
    );
    expect(run.requests).toEqual([]);
    expect(run.output.all).toEqual([]);
});

test("a detail API failure publishes no normal report or certificate and hides request data", async () => {
    const run = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd, `export const marker = "${PRIVATE_CODE}";\n`);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=all") }],
            (request) =>
                Object.keys(request.questions).some((id) => id.includes(":"))
                    ? Response.json(
                          {
                              detail: {
                                  error_type: "invalid_request",
                                  message: `${API_KEY} ${PRIVATE_CODE} ${PRIVATE_STATE}`,
                              },
                          },
                          { status: 400 },
                      )
                    : reviewResponse(request, {
                          baseline: { F01_SHARED_MUTABLE_STATE: 0.8 },
                      }),
        );
    });

    const outcome = run.outcomes[0];
    if (outcome?.status !== "ERROR")
        throw new Error("Expected detail audit failure.");
    expect(outcome.usageAttempts).toHaveLength(2);
    expect(run.outcomes).toMatchObject([
        {
            status: "ERROR",
            exitCode: 2,
            message:
                "Detail audit is incomplete; no certificate or normal verdict was published.",
        },
    ]);
    expect(run.requests).toHaveLength(2);
    expect(Object.keys(callAt(run, 1).payload.questions)).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
    ]);
    expect(
        run.output.all.some(
            (line) =>
                line.startsWith("Original:") ||
                line.startsWith("Question:") ||
                line.startsWith("DETAIL "),
        ),
    ).toBe(false);
    expect(run.output.all).not.toContain("Audit integrity: verified");
    const displayed = `${JSON.stringify(run.outcomes)}\n${run.output.all.join("\n")}`;
    expect(displayed).not.toContain(API_KEY);
    expect(displayed).not.toContain(PRIVATE_CODE);
    expect(displayed).not.toContain(PRIVATE_STATE);
});

test("an incomplete normal response is ERROR and never starts details", async () => {
    const run = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=all") }],
            () =>
                Response.json({
                    answers: {
                        F01_SHARED_MUTABLE_STATE: { type: "noul", noul: 0.1 },
                    },
                    model: MODEL,
                    usage: { input_tokens: 7, output_tokens: 3 },
                }),
        );
    });
    expect(run.outcomes[0]?.status).toBe("ERROR");
    expect(run.outcomes[0]?.exitCode).toBe(2);
    expect(run.requests).toHaveLength(1);
    expect(run.output.all.join("\n")).not.toContain("PASS");
    expect(run.output.all.join("\n")).not.toContain("DETAIL");
});

test("an unmatched detail response is an error and publishes no normal report", async () => {
    const run = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=all") }],
            (request) =>
                Object.keys(request.questions).some((id) => id.includes(":"))
                    ? Response.json({
                          answers: {
                              "F99_UNREQUESTED:c1": {
                                  type: "noul",
                                  noul: 0.61,
                              },
                          },
                          model: MODEL,
                          usage: { input_tokens: 7, output_tokens: 3 },
                      })
                    : reviewResponse(request, {
                          baseline: { F01_SHARED_MUTABLE_STATE: 0.8 },
                      }),
        );
    });

    const outcome = run.outcomes[0];
    if (outcome?.status !== "ERROR")
        throw new Error("Expected detail audit failure.");
    expect(outcome.usageAttempts).toHaveLength(2);
    expect(run.outcomes).toMatchObject([
        {
            status: "ERROR",
            exitCode: 2,
            message:
                "Detail audit is incomplete; no certificate or normal verdict was published.",
        },
    ]);
    expect(run.requests).toHaveLength(2);
    expect(Object.keys(callAt(run, 1).payload.questions)).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
    ]);
    expect(
        run.output.all.some(
            (line) =>
                line.startsWith("Original:") ||
                line.startsWith("Question:") ||
                line.startsWith("DETAIL "),
        ),
    ).toBe(false);
    expect(run.output.all).not.toContain("Audit integrity: verified");
});

test("staged detail locations use HEAD and index snapshots, not later worktree content", async () => {
    const run = await withTemporaryRepository((cwd) => {
        const indexContent =
            'const indexSnapshot = "INDEX_SNAPSHOT_MARKER";\nexport const tracked = 2;\n';
        const worktreeContent =
            'const worktreeSnapshot = "WORKTREE_SNAPSHOT_MARKER";\nexport const tracked = 3;\n';
        changeTrackedFile(cwd, indexContent);
        runGit(cwd, ["add", "tracked.ts"]);
        changeTrackedFile(cwd, worktreeContent);

        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--staged", "--details=all") }],
            (request) =>
                reviewResponse(request, {
                    baseline: { F01_SHARED_MUTABLE_STATE: 0.8 },
                    detail: 0.84,
                }),
        );
    });

    expect(run.outcomes).toEqual([{ status: "PASS", exitCode: 0 }]);
    expect(run.requests).toHaveLength(2);
    const baseline = callAt(run, 0).payload;
    const detail = callAt(run, 1).payload;
    expect(baseline.state.review_source).toBe("staged");
    expect(baseline.state.git_diff).toContain(
        "diff --git a/tracked.ts b/tracked.ts",
    );
    expect(baseline.state.git_diff).toContain(
        '+const indexSnapshot = "INDEX_SNAPSHOT_MARKER";',
    );
    expect(baseline.state.git_diff).not.toContain("WORKTREE_SNAPSHOT_MARKER");
    expect(baseline.state.source_context?.[0]?.content).toBe(
        'const indexSnapshot = "INDEX_SNAPSHOT_MARKER";\nexport const tracked = 2;\n',
    );
    expect(baseline.state.source_context?.[0]?.content).not.toContain(
        "WORKTREE_SNAPSHOT_MARKER",
    );
    expect(
        questionInstructions(detail, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain('"tracked.ts" (old, lines 1-1)');
    expect(
        questionInstructions(detail, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain('"tracked.ts" (new, lines 1-2)');
    expect(
        questionInstructions(detail, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain('+const indexSnapshot = "INDEX_SNAPSHOT_MARKER";');
    expect(
        questionInstructions(detail, "F01_SHARED_MUTABLE_STATE:c1"),
    ).not.toContain("WORKTREE_SNAPSHOT_MARKER");
    expect(run.output.log).toContain(
        'Related candidate: "tracked.ts":1-1 (old HEAD)',
    );
    expect(run.output.log).toContain(
        'Related candidate: "tracked.ts":1-2 (new index)',
    );
    expect(run.output.all.join("\n")).not.toContain("WORKTREE_SNAPSHOT_MARKER");
});

test("textconv-marked changes retain detail evidence from the supplied source snapshot", async () => {
    const run = await withTemporaryRepository((cwd) => {
        writeFileSync(
            join(cwd, ".gitattributes"),
            "tracked.ts diff=noulint-textconv\n",
        );
        runGit(cwd, ["add", ".gitattributes"]);
        runGit(cwd, ["config", "diff.noulint-textconv.textconv", "cat"]);
        changeTrackedFile(cwd);

        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=all") }],
            (request) =>
                reviewResponse(request, {
                    baseline: { F01_SHARED_MUTABLE_STATE: 0.8 },
                }),
        );
    });

    expect(run.outcomes).toEqual([{ status: "PASS", exitCode: 0 }]);
    expect(run.requests).toHaveLength(2);
    const baseline = callAt(run, 0).payload;
    const detail = callAt(run, 1).payload;
    expect(baseline.state.review_source).toBe("diff");
    expect(baseline.state.source_context?.[0]?.content).toBe(
        "export const tracked = 2;\n",
    );
    expect(Object.keys(detail.questions)).toEqual([
        "F01_SHARED_MUTABLE_STATE:c1",
    ]);
    expect(
        questionInstructions(detail, "F01_SHARED_MUTABLE_STATE:c1"),
    ).toContain(
        `Original review question:\n${FULL_QUESTIONS.F01_SHARED_MUTABLE_STATE}`,
    );
    expect(run.output.log).toContain(
        "Details: 1 selected / 1 eligible; 0 omitted by count.",
    );
    expect(
        run.output.all.filter((line) =>
            line.startsWith("Audit integrity: verified;"),
        ),
    ).toHaveLength(2);
});

test("no targets and all-PASS reviews do not make extra requests", async () => {
    const empty = await withTemporaryRepository((cwd) =>
        captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=all") }],
            () => {
                throw new Error("An empty review must not reach HTTP.");
            },
        ),
    );

    expect(empty.outcomes).toEqual([{ status: "PASS", exitCode: 0 }]);
    expect(empty.requests).toEqual([]);
    expect(empty.output.log).toEqual(["No git diff changes."]);

    const allPass = await withTemporaryRepository((cwd) => {
        changeTrackedFile(cwd);
        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--details=all") }],
            (request) => reviewResponse(request),
        );
    });

    expect(allPass.outcomes).toEqual([{ status: "PASS", exitCode: 0 }]);
    expect(allPass.requests).toHaveLength(1);
    expect(allPass.output.log.at(-1)).toBe(
        "Details: 0 selected / 0 eligible; 0 omitted by count.",
    );
    expect(allPass.output.all.some((line) => line.startsWith("DETAIL "))).toBe(
        false,
    );
});

test("project audit explains exclusions without sending sensitive or ignored source", async () => {
    const run = await withTemporaryRepository((cwd) => {
        writeFileSync(join(cwd, ".gitignore"), "ignored.ts\n");
        writeFileSync(join(cwd, "ignored.ts"), "IGNORED_SOURCE_SENTINEL\n");
        writeFileSync(join(cwd, ".env"), "SENSITIVE_ENV_SENTINEL\n");
        mkdirSync(join(cwd, "secrets"));
        writeFileSync(
            join(cwd, "secrets", "token.ts"),
            "SENSITIVE_PATH_SENTINEL\n",
        );
        writeFileSync(join(cwd, "safe.ts"), "export const safe = true;\n");
        runGit(cwd, ["add", "-f", ".env", "secrets/token.ts"]);

        return captureMainScenarios(
            cwd,
            [{ args: argsFor(cwd, "--project", "--details=all") }],
            (request) =>
                reviewResponse(request, {
                    baseline: { F01_SHARED_MUTABLE_STATE: 0.8 },
                    detail: 0.84,
                }),
        );
    });

    expect(run.outcomes[0]?.status).toBe("PASS");
    expect(run.outcomes[0]?.exitCode).toBe(0);
    expect(run.requests).toHaveLength(2);
    expect(
        run.output.all.some((line) =>
            line.startsWith("Audit integrity: verified"),
        ),
    ).toBe(true);
    const transmitted = JSON.stringify(
        run.requests.map(({ payload }) => payload),
    );
    expect(transmitted).not.toContain("IGNORED_SOURCE_SENTINEL");
    expect(transmitted).not.toContain("SENSITIVE_ENV_SENTINEL");
    expect(transmitted).not.toContain("SENSITIVE_PATH_SENTINEL");
    const displayed = `${JSON.stringify(run.outcomes)}\n${run.output.all.join("\n")}`;
    expect(displayed).not.toContain("IGNORED_SOURCE_SENTINEL");
    expect(displayed).not.toContain("SENSITIVE_ENV_SENTINEL");
    expect(displayed).not.toContain("SENSITIVE_PATH_SENTINEL");
});
