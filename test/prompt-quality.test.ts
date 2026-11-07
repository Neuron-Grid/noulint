import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    type EvaluationDependencies,
    main,
} from "@/scripts/eval-prompt-quality.ts";
import {
    checkDataset,
    type Dataset,
    type DatasetFileRead,
    type LoadedSample,
    nodeDatasetReader,
    samplesInSplit,
} from "@/scripts/prompt-quality/dataset.ts";
import {
    type AttemptLedger,
    evaluateSample,
    type SampleEvaluation,
} from "@/scripts/prompt-quality/evaluate.ts";
import {
    checkResultCoverage,
    detailPromptInput,
    parseResultLines,
    promptFingerprint,
    promptFingerprints,
    RESULT_SCHEMA,
    type ResultRecord,
    resultRecord,
    summarizeResults,
} from "@/scripts/prompt-quality/results.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { DEFAULT_AUDIT_RULE_IDS } from "@/src/audit/audit-rules.ts";
import { DETAIL_FOCUS_POLICY } from "@/src/audit/details/questions.ts";
import { questionForSource } from "@/src/audit/rules.ts";
import type { SystemOneRequest } from "@/src/audit/system-one/model.ts";

const DATASET_ROOT = join(import.meta.dir, "..", "eval", "prompt-quality");

const loadRealDataset = (): Dataset => {
    const checked = checkDataset(
        nodeDatasetReader(DATASET_ROOT),
        DEFAULT_AUDIT_RULE_IDS,
    );
    if (!checked.ok) throw new Error(checked.issues.join("\n"));
    return checked.dataset;
};

test("covers every rule with both labels in each language and split", () => {
    const dataset = loadRealDataset();
    expect(dataset.languages.map(({ id }) => id)).toEqual([
        "typescript",
        "python",
        "rust",
    ]);
    for (const split of ["dev", "test"] as const) {
        const samples = samplesInSplit(dataset, split);
        // One clean/violation pair per rule and language, plus a second F06 pair.
        expect(samples).toHaveLength(
            (DEFAULT_AUDIT_RULE_IDS.length + 1) * 2 * dataset.languages.length,
        );
    }
    expect(new Set(dataset.samples.map(({ id }) => id)).size).toBe(
        dataset.samples.length,
    );
});

test("keeps dev and test samples distinct", () => {
    const dataset = loadRealDataset();
    const devHashes = new Set(
        samplesInSplit(dataset, "dev").map(({ contentHash }) => contentHash),
    );
    expect(
        samplesInSplit(dataset, "test").filter(({ contentHash }) =>
            devHashes.has(contentHash),
        ),
    ).toEqual([]);
});

const RULES = ["ALPHA_RULE", "BETA_RULE"] as const;

type FixtureSample = {
    id: string;
    rule: string;
    label: string;
    language: string;
    split: string;
    files: string[];
    rationale: string;
    boundary?: string;
};

/** A complete one-language dataset: every split × rule × label has one sample. */
const fixtureSamples = (): FixtureSample[] =>
    (["dev", "test"] as const).flatMap((split) =>
        RULES.flatMap((rule) =>
            (["violation", "clean"] as const).map((label) => ({
                id: `${split}-${rule.toLowerCase().replace("_", "-")}-${label}`,
                rule,
                label,
                language: "toy",
                split,
                files: [`${split}/${rule}-${label}/module.toy`],
                rationale: "Fixture rationale.",
            })),
        ),
    );

const fixtureFiles = (
    samples: readonly FixtureSample[],
    overrides: Readonly<Record<string, string>> = {},
) =>
    new Map<string, string>([
        [
            "dataset.json",
            JSON.stringify({
                version: 1,
                languages: [
                    {
                        id: "toy",
                        extensions: [".toy"],
                        manifest: "toy/manifest.json",
                    },
                ],
            }),
        ],
        [
            "toy/manifest.json",
            JSON.stringify({ version: 1, language: "toy", samples }),
        ],
        ...samples.flatMap((sample) =>
            sample.files.map((file) => [`toy/${file}`, "value 1\n"] as const),
        ),
        ...Object.entries(overrides),
    ]);

const readerFor =
    (files: ReadonlyMap<string, string>) =>
    (path: string): DatasetFileRead => {
        const text = files.get(path);
        return text === undefined
            ? { kind: "missing" }
            : { kind: "file", text };
    };

const issuesOf = (files: ReadonlyMap<string, string>) => {
    const checked = checkDataset(readerFor(files), RULES);
    return checked.ok ? [] : checked.issues;
};

test("accepts a complete dataset and sends only file basenames", () => {
    const checked = checkDataset(
        readerFor(fixtureFiles(fixtureSamples())),
        RULES,
    );
    if (!checked.ok) throw new Error(checked.issues.join("\n"));
    expect(checked.dataset.samples).toHaveLength(8);
    expect(checked.dataset.samples[0]?.contents).toEqual([
        { name: "module.toy", text: "value 1\n" },
    ]);
});

test("rejects duplicate sample IDs", () => {
    const samples = fixtureSamples();
    const [first, second, ...rest] = samples;
    if (first === undefined || second === undefined)
        throw new Error("fixture is empty");
    expect(
        issuesOf(fixtureFiles([first, { ...second, id: first.id }, ...rest])),
    ).toContain(`duplicate sample id ${first.id}`);
});

test("rejects a missing referenced file", () => {
    const samples = fixtureSamples();
    const files = fixtureFiles(samples);
    files.delete(`toy/${samples[0]?.files[0]}`);
    expect(issuesOf(files).some((issue) => issue.includes("missing"))).toBe(
        true,
    );
});

test("requires both labels for every rule in every split", () => {
    const samples = fixtureSamples().filter(
        ({ split, rule, label }) =>
            !(split === "test" && rule === "BETA_RULE" && label === "clean"),
    );
    expect(issuesOf(fixtureFiles(samples))).toEqual([
        "no sample for toy/test/BETA_RULE/clean",
    ]);
});

test("rejects unknown rules, unsafe paths, unknown keys, and misplaced boundaries", () => {
    const [first, second, third, fourth, ...rest] = fixtureSamples();
    if (!first || !second || !third || !fourth)
        throw new Error("fixture is too small");
    const withExtra = { ...third, extra: true };
    const issues = issuesOf(
        fixtureFiles([
            { ...first, rule: "GAMMA_RULE" },
            { ...second, files: ["../escape.toy"] },
            withExtra,
            { ...fourth, label: "violation", boundary: "composition-root" },
            ...rest,
        ]),
    );
    expect(issues.join("\n")).toContain(
        "rule must be one of the audited rule IDs",
    );
    expect(issues.join("\n")).toContain("files must be unique contained paths");
    expect(issues.join("\n")).toContain("unknown key extra");
    expect(issues.join("\n")).toContain(
        "boundary must be a kebab-case tag on a clean sample",
    );
});

test("rejects names or contents that reveal the rule or label", () => {
    const samples = fixtureSamples();
    const path = `toy/${samples[0]?.files[0]}`;
    expect(
        issuesOf(
            fixtureFiles(samples, {
                [path]: "// intentional violation of the rule\n",
            }),
        ).join("\n"),
    ).toContain("name or content reveals the rule or label");
    expect(
        issuesOf(
            fixtureFiles(samples, { [path]: "// see F01 for details\n" }),
        ).join("\n"),
    ).toContain("name or content reveals the rule or label");
    expect(
        issuesOf(fixtureFiles(samples, { [path]: "let x: f64 = 1.0;\n" })),
    ).toEqual([]);
});

const realSample = (id: string): LoadedSample => {
    const sample = loadRealDataset().samples.find(
        (candidate) => candidate.id === id,
    );
    if (sample === undefined) throw new Error(`no sample ${id}`);
    return sample;
};

/** Answers every question locally; the target rule gets `target`, others 0.1. */
const answeringTransport =
    (targetRule: string, target: number): Fetch =>
    async (_input, init) => {
        const body: SystemOneRequest = JSON.parse(String(init?.body));
        return Response.json({
            model: "jev-local-fixture",
            answers: Object.fromEntries(
                Object.keys(body.questions).map((id) => [
                    id,
                    { type: "noul", noul: id === targetRule ? target : 0.1 },
                ]),
            ),
            usage: { input_tokens: 11, output_tokens: 2 },
        });
    };

const LOCAL_CONNECTION = { apiKey: "prompt-quality-test-key" };

test("reads the target rule from an independently verified certificate", async () => {
    const sample = realSample("ts-dev-f01-violation");
    const evaluation = await evaluateSample(
        { rule: sample.rule, contents: sample.contents },
        {
            connection: LOCAL_CONNECTION,
            transport: answeringTransport(sample.rule, 0.8),
            experimentalOptIn: false,
            ruleIds: DEFAULT_AUDIT_RULE_IDS,
        },
    );
    if (evaluation.status !== "answered") throw new Error(evaluation.message);
    expect(evaluation.probability).toBe(0.8);
    expect(evaluation.classification).toBe("WARN");
    expect(evaluation.prediction).toBe("violation");
    expect(evaluation.reportedModel).toBe("jev-local-fixture");
    expect(Object.keys(evaluation.probabilities).toSorted()).toEqual(
        [...DEFAULT_AUDIT_RULE_IDS].toSorted(),
    );
    expect(evaluation.plannedRequests).toBe(1);
    expect(evaluation.attempts.requestBodyBytes).toHaveLength(1);
    expect(evaluation.attempts.ledger).toMatchObject({
        attempts: 1,
        retries: 0,
        unknownUsage: 0,
        usage: { tokens: { input: 11, output: 2 } },
    });
});

test("records a provider failure as an error with its attempt ledger", async () => {
    const evaluation = await evaluateSample(realSample("py-test-s10-clean"), {
        connection: LOCAL_CONNECTION,
        transport: async () => new Response("unavailable", { status: 500 }),
        experimentalOptIn: false,
        ruleIds: DEFAULT_AUDIT_RULE_IDS,
    });
    expect(evaluation.status).toBe("error");
    expect(evaluation.attempts.ledger?.httpStatuses).toEqual([
        500, 500, 500, 500,
    ]);
    expect(evaluation.attempts.ledger?.unknownUsage).toBe(4);
    expect(JSON.stringify(evaluation)).not.toContain("unavailable");
});

const RUN = {
    runId: "2026-10-16T00:00:00.000Z",
    promptFingerprint: "p1",
    changePromptFingerprint: "c1",
    detailPromptFingerprint: "d1",
};

const answered = (
    probability: number,
    usage: AttemptLedger["usage"] = { tokens: { input: 10, output: 1 } },
) => {
    const classification =
        probability <= 0.3
            ? "PASS"
            : probability < 0.7
              ? "UNCERTAIN"
              : probability < 0.9
                ? "WARN"
                : "BLOCK";
    return {
        status: "answered",
        probability,
        classification,
        prediction:
            classification === "PASS"
                ? "clean"
                : classification === "UNCERTAIN"
                  ? "uncertain"
                  : "violation",
        probabilities: {},
        providerId: "typesafe",
        modelId: "jev",
        reportedModel: "jev-fixture",
        plannedRequests: 1,
        attempts: {
            requestBodyBytes: [100],
            ledger: {
                attempts: 1,
                retries: 0,
                failed: 0,
                unknownUsage: 0,
                httpStatuses: [200],
                usage,
            },
        },
        certificateHash: "c",
    } satisfies SampleEvaluation;
};

const failed: SampleEvaluation = {
    status: "error",
    message: "provider failed",
    attempts: { requestBodyBytes: [100], ledger: null },
};

const dataset = loadRealDataset();
const sampleOf = (id: string) => {
    const sample = dataset.samples.find((candidate) => candidate.id === id);
    if (sample === undefined) throw new Error(`no sample ${id}`);
    return sample;
};

test("partitions answered records into correct, UNCERTAIN, false positives, and misses", () => {
    const records: ResultRecord[] = [
        resultRecord(RUN, sampleOf("ts-dev-f01-violation"), answered(0.95)),
        resultRecord(RUN, sampleOf("ts-dev-f02-violation"), answered(0.2)),
        resultRecord(RUN, sampleOf("ts-dev-f01-clean"), answered(0.75)),
        resultRecord(RUN, sampleOf("py-dev-f01-clean"), answered(0.5)),
        resultRecord(RUN, sampleOf("rs-dev-f01-clean"), answered(0.3)),
        resultRecord(RUN, sampleOf("rs-dev-f01-violation"), failed),
    ];
    const summary = summarizeResults(records);
    expect(summary.overall).toEqual({
        samples: 6,
        errors: 1,
        answered: 5,
        correct: 2,
        uncertain: 1,
        falsePositives: 1,
        misses: 1,
        answeredViolations: 2,
        answeredClean: 3,
    });
    expect(
        summary.byRule.find(([rule]) => rule === "F02_MUTATION_SCOPE")?.[1]
            .misses,
    ).toBe(1);
    expect(summary.byLanguage.map(([language]) => language)).toEqual([
        "python",
        "rust",
        "typescript",
    ]);
    expect(summary.httpRequests).toBe(6);
    expect(summary.usage).toEqual({ tokens: { input: 50, output: 5 } });
    expect(summary.unknownUsageRecords).toBe(1);
});

test("refuses duplicate, stale, foreign-split, and mixed-prompt records", () => {
    const sample = sampleOf("ts-dev-f01-violation");
    const coverage = checkResultCoverage(
        [
            resultRecord(RUN, sample, answered(0.9)),
            resultRecord(RUN, sample, answered(0.9)),
            resultRecord(
                RUN,
                { ...sampleOf("ts-dev-f02-violation"), contentHash: "old" },
                answered(0.9),
            ),
            resultRecord(RUN, sampleOf("ts-test-f01-violation"), answered(0.9)),
            resultRecord(
                { ...RUN, promptFingerprint: "p2" },
                sampleOf("ts-dev-f03-violation"),
                answered(0.9),
            ),
        ],
        dataset,
        "dev",
    );
    expect(coverage.issues).toEqual([
        "ts-dev-f02-violation: label or content changed",
        "ts-test-f01-violation: not a dev sample",
        "ts-dev-f01-violation: recorded more than once",
        "records come from more than one prompt fingerprint",
    ]);
    expect(coverage.missing).toHaveLength(123);
});

test("rejects malformed result lines", () => {
    const record = resultRecord(
        RUN,
        sampleOf("ts-dev-f01-violation"),
        answered(0.9),
    );
    const parsed = parseResultLines(
        [
            JSON.stringify(record),
            "{not json",
            JSON.stringify({ ...record, schema: "other" }),
            JSON.stringify({
                ...record,
                evaluation: { ...answered(0.9), probability: 2 },
            }),
            "",
        ].join("\n"),
        "results.jsonl",
    );
    expect(parsed.records).toHaveLength(1);
    expect(parsed.issues).toEqual([
        "results.jsonl:2: invalid result record",
        "results.jsonl:3: invalid result record",
        "results.jsonl:4: invalid result record",
    ]);
});

/** Parses untrusted evaluation metadata inside an otherwise valid stored record. */
const parseStoredEvaluation = (evaluation: unknown) =>
    parseResultLines(
        JSON.stringify({
            ...resultRecord(
                RUN,
                sampleOf("ts-dev-f01-violation"),
                answered(0.9),
            ),
            evaluation,
        }),
        "results.jsonl",
    );

test.each([
    ["missing provider", { ...answered(0.9), providerId: undefined }],
    ["empty provider", { ...answered(0.9), providerId: " " }],
    ["empty model", { ...answered(0.9), reportedModel: "" }],
    ["provider newline", { ...answered(0.9), providerId: "typesafe\nPASS" }],
    ["model control", { ...answered(0.9), reportedModel: "jev-\u001b[2J" }],
    ["classification", { ...answered(0.9), classification: "PASS" }],
    ["prediction", { ...answered(0.9), prediction: "clean" }],
    ["negative usage", answered(0.9, { tokens: { input: -1, output: 1 } })],
    [
        "unsafe usage",
        answered(0.9, {
            tokens: { input: 1, output: Number.MAX_SAFE_INTEGER + 1 },
        }),
    ],
    ["empty unit", answered(0.9, { " ": { input: 1, output: 1 } })],
    [
        "unit newline",
        answered(0.9, { "tokens\nPASS": { input: 1, output: 1 } }),
    ],
    [
        "unit paragraph separator",
        answered(0.9, { "tokens\u2029PASS": { input: 1, output: 1 } }),
    ],
] as const)("rejects invalid summary metadata: %s", (_name, evaluation) => {
    const parsed = parseStoredEvaluation(evaluation);
    expect(parsed.records).toEqual([]);
    expect(parsed.issues).toEqual(["results.jsonl:1: invalid result record"]);
});

test.each([
    "runId",
    "promptFingerprint",
    "changePromptFingerprint",
    "detailPromptFingerprint",
] as const)("rejects control characters in %s", (field) => {
    const record = resultRecord(
        RUN,
        sampleOf("ts-dev-f01-violation"),
        answered(0.9),
    );
    const parsed = parseResultLines(
        JSON.stringify({ ...record, [field]: "p1\nPASS" }),
        "results.jsonl",
    );
    expect(parsed.records).toEqual([]);
    expect(parsed.issues).toEqual(["results.jsonl:1: invalid result record"]);
});

test("preserves fractional usage for provider-defined units", () => {
    const parsed = parseStoredEvaluation(
        answered(0.9, { credits: { input: 1.25, output: 0.5 } }),
    );
    expect(parsed.issues).toEqual([]);
    expect(summarizeResults(parsed.records).usage).toEqual({
        credits: { input: 1.25, output: 0.5 },
    });
});

test.each(["input", "output"] as const)(
    "refuses aggregate usage overflow in %s",
    (quantity) => {
        const parsed = parseStoredEvaluation(
            answered(0.9, {
                tokens: {
                    input: 0,
                    output: 0,
                    [quantity]: Number.MAX_SAFE_INTEGER,
                },
            }),
        );
        expect(parsed.issues).toEqual([]);
        expect(() =>
            summarizeResults([...parsed.records, ...parsed.records]),
        ).toThrow("Result usage totals exceed the safe numeric range.");
    },
);

test("refuses overflow in aggregate request body bytes", () => {
    const evaluation = answered(0.9);
    const parsed = parseStoredEvaluation({
        ...evaluation,
        attempts: {
            ...evaluation.attempts,
            requestBodyBytes: [Number.MAX_SAFE_INTEGER, 1],
        },
    });
    expect(parsed.issues).toEqual([]);
    expect(() => summarizeResults(parsed.records)).toThrow(
        "Result request body bytes exceed the safe integer range.",
    );
});

test("records the project, change, and detail prompt fingerprints", () => {
    const fingerprints = promptFingerprints();
    expect(fingerprints.promptFingerprint).toBe(promptFingerprint());
    expect(new Set(Object.values(fingerprints)).size).toBe(3);
    for (const value of Object.values(fingerprints))
        expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(
        resultRecord(
            { runId: RUN.runId, ...fingerprints },
            sampleOf("ts-dev-f01-violation"),
            answered(0.9),
        ),
    ).toMatchObject({ schema: RESULT_SCHEMA, ...fingerprints });
});

test("the detail fingerprint covers every rule's candidate question in both review targets", () => {
    const targets = detailPromptInput();
    expect(targets.map(({ source }) => source)).toEqual(["project", "diff"]);
    for (const { source, questions, state } of targets) {
        expect(questions.map(({ id }) => id)).toEqual(
            DEFAULT_AUDIT_RULE_IDS.map((rule) => `${rule}:c1`),
        );
        for (const [index, rule] of DEFAULT_AUDIT_RULE_IDS.entries()) {
            const original = questionForSource(source, rule);
            const instructions = questions[index]?.question.instructions;
            expect(instructions).toContain(
                `Original review question:\n${original?.instructions}`,
            );
            expect(instructions).toContain(
                `Original review criteria:\n${JSON.stringify(original?.criteria)}`,
            );
        }
        expect(state.evaluation_policy).toContain(DETAIL_FOCUS_POLICY);
    }
});

/** A line as written before the change and detail fingerprints were recorded. */
const legacyLine = (sample: LoadedSample, evaluation: SampleEvaluation) =>
    JSON.stringify({
        schema: "noulint-prompt-quality/v1",
        runId: RUN.runId,
        promptFingerprint: RUN.promptFingerprint,
        sample: {
            id: sample.id,
            rule: sample.rule,
            label: sample.label,
            language: sample.language,
            split: sample.split,
            contentHash: sample.contentHash,
        },
        evaluation,
    });

test("reads legacy records but requires every fingerprint in current records", () => {
    const current = resultRecord(
        RUN,
        sampleOf("ts-dev-f02-violation"),
        answered(0.9),
    );
    const parsed = parseResultLines(
        [
            legacyLine(sampleOf("ts-dev-f01-violation"), answered(0.9)),
            JSON.stringify(current),
            JSON.stringify({ ...current, detailPromptFingerprint: undefined }),
            JSON.stringify({ ...current, changePromptFingerprint: 1 }),
        ].join("\n"),
        "results.jsonl",
    );
    expect(parsed.records.map(({ schema }) => schema)).toEqual([
        "noulint-prompt-quality/v1",
        RESULT_SCHEMA,
    ]);
    expect(parsed.issues).toEqual([
        "results.jsonl:3: invalid result record",
        "results.jsonl:4: invalid result record",
    ]);
});

test("refuses records that differ in change or detail prompt fingerprints", () => {
    const issuesOf = (records: readonly ResultRecord[]) =>
        checkResultCoverage(records, dataset, "dev").issues;
    const legacy = parseResultLines(
        legacyLine(sampleOf("ts-dev-f01-violation"), answered(0.9)),
        "legacy.jsonl",
    ).records;
    const mixedPrompts = [
        "records come from more than one change prompt fingerprint",
        "records come from more than one detail prompt fingerprint",
    ];
    expect(
        issuesOf([
            ...legacy,
            resultRecord(RUN, sampleOf("ts-dev-f02-violation"), answered(0.9)),
        ]),
    ).toEqual(mixedPrompts);
    expect(
        issuesOf([
            resultRecord(RUN, sampleOf("ts-dev-f01-violation"), answered(0.9)),
            resultRecord(
                { ...RUN, changePromptFingerprint: "c2" },
                sampleOf("ts-dev-f02-violation"),
                answered(0.9),
            ),
            resultRecord(
                { ...RUN, detailPromptFingerprint: "d2" },
                sampleOf("ts-dev-f03-violation"),
                answered(0.9),
            ),
        ]),
    ).toEqual(mixedPrompts);
});

const captureDependencies = (): EvaluationDependencies & {
    logs: string[];
    errors: string[];
} => {
    const logs: string[] = [];
    const errors: string[] = [];
    return {
        datasetRoot: DATASET_ROOT,
        environment: {},
        transport: async () => {
            throw new Error("tests must not send requests");
        },
        now: () => new Date("2026-10-16T00:00:00.000Z"),
        output: {
            log: (line) => logs.push(line),
            error: (line) => errors.push(line),
        },
        logs,
        errors,
    };
};

test("check validates the dataset offline", async () => {
    const dependencies = captureDependencies();
    expect(await main(["check"], dependencies)).toBe(0);
    expect(dependencies.logs.join("\n")).toContain(
        "Dataset is valid: 252 samples (dev 126, test 126)",
    );
});

test("rejects unknown commands and runs without an output file", async () => {
    const dependencies = captureDependencies();
    expect(await main(["evaluate"], dependencies)).toBe(2);
    expect(await main(["run", "--split", "dev"], dependencies)).toBe(2);
    expect(
        await main(["run", "--split", "all", "--out", "x"], dependencies),
    ).toBe(2);
    expect(dependencies.errors.join("\n")).toContain("Usage:");
});

const withResultFile = async (
    text: string,
    check: (path: string) => Promise<void>,
) => {
    const directory = mkdtempSync(
        join(tmpdir(), "noulint-prompt-quality-test-"),
    );
    try {
        const path = join(directory, "results.jsonl");
        writeFileSync(path, text);
        await check(path);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
};

test("summarize reports partial coverage as a failure unless allowed", async () => {
    const text = `${JSON.stringify(resultRecord(RUN, sampleOf("ts-dev-f01-violation"), answered(0.9)))}\n`;
    await withResultFile(text, async (path) => {
        const strict = captureDependencies();
        expect(await main(["summarize", "--split", "dev", path], strict)).toBe(
            1,
        );
        expect(strict.logs.join("\n")).toContain("Coverage: 1/126 dev samples");
        const partial = captureDependencies();
        expect(
            await main(
                ["summarize", "--split", "dev", "--allow-partial", path],
                partial,
            ),
        ).toBe(0);
        expect(partial.logs).toContain(
            "Prompt fingerprints: project p1; change c1; detail d1",
        );
    });
});

test("summarize reads a legacy result file and reports its unrecorded fingerprints", async () => {
    const text = `${legacyLine(sampleOf("ts-dev-f01-violation"), answered(0.9))}\n`;
    await withResultFile(text, async (path) => {
        const dependencies = captureDependencies();
        expect(
            await main(
                ["summarize", "--split", "dev", "--allow-partial", path],
                dependencies,
            ),
        ).toBe(0);
        expect(dependencies.errors).toEqual([]);
        expect(dependencies.logs).toContain(
            "Prompt fingerprints: project p1; change not recorded; detail not recorded",
        );
        expect(dependencies.logs.join("\n")).toContain(
            "Coverage: 1/126 dev samples",
        );
    });
});

test.each(["usage", "request body bytes"])(
    "summarize fails closed on aggregate %s overflow",
    async (quantity) => {
        const evaluation =
            quantity === "usage"
                ? answered(0.9, {
                      tokens: { input: Number.MAX_SAFE_INTEGER, output: 0 },
                  })
                : {
                      ...answered(0.9),
                      attempts: {
                          ...answered(0.9).attempts,
                          requestBodyBytes: [Number.MAX_SAFE_INTEGER],
                      },
                  };
        const text = ["ts-dev-f01-violation", "ts-dev-f01-clean"]
            .map((id) =>
                JSON.stringify(resultRecord(RUN, sampleOf(id), evaluation)),
            )
            .join("\n");
        await withResultFile(text, async (path) => {
            const dependencies = captureDependencies();
            expect(
                await main(
                    ["summarize", "--split", "dev", "--allow-partial", path],
                    dependencies,
                ),
            ).toBe(1);
            expect(dependencies.logs).toEqual([]);
            expect(dependencies.errors).toEqual([
                quantity === "usage"
                    ? "RangeError: Result usage totals exceed the safe numeric range."
                    : "RangeError: Result request body bytes exceed the safe integer range.",
            ]);
        });
    },
);
