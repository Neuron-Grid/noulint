import { hashJson } from "../../src/review/audit.ts";
import { parseStrictJson } from "../../src/review/providers/strict-json.ts";
import { PROJECT_QUESTIONS } from "../../src/review/rules.ts";
import { buildReviewState } from "../../src/review/state.ts";
import type { ReviewInput } from "../../src/type/review/source.ts";
import {
    DATASET_SPLITS,
    type Dataset,
    type DatasetSplit,
    type LoadedSample,
    SAMPLE_LABELS,
    type SampleLabel,
} from "./dataset.ts";
import type { Prediction, SampleEvaluation } from "./evaluate.ts";

/**
 * One JSONL line per evaluated sample, and the summary over a complete split.
 * Records carry the prompt fingerprint and sample content hash so a summary
 * can refuse stale labels or a mixture of prompt versions.
 */

export const RESULT_SCHEMA = "noulint-prompt-quality/v1";

export type ResultRecord = {
    schema: typeof RESULT_SCHEMA;
    runId: string;
    promptFingerprint: string;
    sample: {
        id: string;
        rule: string;
        label: SampleLabel;
        language: string;
        split: DatasetSplit;
        boundary?: string;
        contentHash: string;
    };
    evaluation: SampleEvaluation;
};

const EMPTY_PROJECT: ReviewInput = {
    source: "project",
    labels: { change: "", noChanges: "", noReviewableChanges: "", noDiff: "" },
    changedPaths: [],
    reviewablePaths: [],
    diff: "",
    sourceContext: [],
    skippedSensitive: [],
    skippedGenerated: [],
    skippedUnsupported: [],
};

/**
 * Hash of the project questions and the source-free project state (task and
 * evaluation policy) that every unpartitioned sample request carries.
 */
export const promptFingerprint = () =>
    hashJson({
        questions: PROJECT_QUESTIONS,
        state: buildReviewState(EMPTY_PROJECT, { partitioned: false }),
    });

export const resultRecord = (
    run: Readonly<{ runId: string; promptFingerprint: string }>,
    sample: LoadedSample,
    evaluation: SampleEvaluation,
): ResultRecord => ({
    schema: RESULT_SCHEMA,
    runId: run.runId,
    promptFingerprint: run.promptFingerprint,
    sample: {
        id: sample.id,
        rule: sample.rule,
        label: sample.label,
        language: sample.language,
        split: sample.split,
        ...(sample.boundary === undefined ? {} : { boundary: sample.boundary }),
        contentHash: sample.contentHash,
    },
    evaluation,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const PREDICTIONS: readonly Prediction[] = ["violation", "clean", "uncertain"];

const isProbability = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1;

const isCount = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isUsage = (value: unknown) =>
    value === null ||
    (isRecord(value) &&
        Object.values(value).every(
            (unit) =>
                isRecord(unit) &&
                Number.isFinite(unit["input"]) &&
                Number.isFinite(unit["output"]),
        ));

const isAttemptSummary = (value: unknown) =>
    isRecord(value) &&
    Array.isArray(value["requestBodyBytes"]) &&
    value["requestBodyBytes"].every(isCount) &&
    (value["ledger"] === null ||
        (isRecord(value["ledger"]) &&
            isCount(value["ledger"]["unknownUsage"]) &&
            isUsage(value["ledger"]["usage"])));

/** Only the fields the summary reads are checked; the rest is carried as written. */
const isEvaluation = (value: unknown): value is SampleEvaluation =>
    isRecord(value) &&
    isAttemptSummary(value["attempts"]) &&
    ((value["status"] === "error" && typeof value["message"] === "string") ||
        (value["status"] === "answered" &&
            isProbability(value["probability"]) &&
            PREDICTIONS.some(
                (prediction) => prediction === value["prediction"],
            ) &&
            typeof value["reportedModel"] === "string"));

const isSampleReference = (value: unknown) =>
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["rule"] === "string" &&
    SAMPLE_LABELS.some((label) => label === value["label"]) &&
    typeof value["language"] === "string" &&
    DATASET_SPLITS.some((split) => split === value["split"]) &&
    typeof value["contentHash"] === "string";

const isResultRecord = (value: unknown): value is ResultRecord =>
    isRecord(value) &&
    value["schema"] === RESULT_SCHEMA &&
    typeof value["runId"] === "string" &&
    typeof value["promptFingerprint"] === "string" &&
    isSampleReference(value["sample"]) &&
    isEvaluation(value["evaluation"]);

/** Parses JSONL result text; every nonblank line must be a valid record. */
export const parseResultLines = (
    text: string,
    source: string,
): { records: ResultRecord[]; issues: string[] } => {
    const lines = text
        .split("\n")
        .map((line, index) => ({ line, number: index + 1 }))
        .filter(({ line }) => line.trim().length > 0)
        .map(({ line, number }) => {
            const value = parseStrictJson(line);
            return value.ok && isResultRecord(value.value)
                ? { record: value.value }
                : { issue: `${source}:${number}: invalid result record` };
        });
    return {
        records: lines.flatMap((line) =>
            "record" in line ? [line.record] : [],
        ),
        issues: lines.flatMap((line) => ("issue" in line ? [line.issue] : [])),
    };
};

const sameSample = (record: ResultRecord, sample: LoadedSample) =>
    record.sample.rule === sample.rule &&
    record.sample.label === sample.label &&
    record.sample.language === sample.language &&
    record.sample.split === sample.split &&
    record.sample.contentHash === sample.contentHash;

export type ResultCoverage = {
    /** Problems that make the records unusable for this split. */
    issues: readonly string[];
    /** Split samples without a record. */
    missing: readonly string[];
};

/**
 * Each record must name a current sample of the split with unchanged label and
 * content, at most once, and every record must come from one prompt version.
 */
export const checkResultCoverage = (
    records: readonly ResultRecord[],
    dataset: Dataset,
    split: DatasetSplit,
): ResultCoverage => {
    const samples = new Map(
        dataset.samples
            .filter((sample) => sample.split === split)
            .map((sample) => [sample.id, sample]),
    );
    const counts = new Map<string, number>();
    for (const { sample } of records)
        counts.set(sample.id, (counts.get(sample.id) ?? 0) + 1);
    const fingerprints = new Set(
        records.map(({ promptFingerprint }) => promptFingerprint),
    );
    return {
        issues: [
            ...records.flatMap((record) => {
                const sample = samples.get(record.sample.id);
                if (sample === undefined)
                    return [`${record.sample.id}: not a ${split} sample`];
                return sameSample(record, sample)
                    ? []
                    : [`${record.sample.id}: label or content changed`];
            }),
            ...[...counts]
                .filter(([, count]) => count > 1)
                .map(([id]) => `${id}: recorded more than once`),
            ...(fingerprints.size > 1
                ? ["records come from more than one prompt fingerprint"]
                : []),
        ],
        missing: [...samples.keys()].filter((id) => !counts.has(id)),
    };
};

export type Tally = {
    samples: number;
    errors: number;
    answered: number;
    correct: number;
    uncertain: number;
    falsePositives: number;
    misses: number;
    answeredViolations: number;
    answeredClean: number;
};

const EMPTY_TALLY: Tally = {
    samples: 0,
    errors: 0,
    answered: 0,
    correct: 0,
    uncertain: 0,
    falsePositives: 0,
    misses: 0,
    answeredViolations: 0,
    answeredClean: 0,
};

const one = (condition: boolean) => (condition ? 1 : 0);

/** Adds one record: correct, UNCERTAIN, false positive, and miss partition the answered records. */
const tallied = (tally: Tally, record: ResultRecord): Tally => {
    const { evaluation } = record;
    if (evaluation.status === "error")
        return {
            ...tally,
            samples: tally.samples + 1,
            errors: tally.errors + 1,
        };
    const violation = record.sample.label === "violation";
    const predicted = evaluation.prediction;
    return {
        ...tally,
        samples: tally.samples + 1,
        answered: tally.answered + 1,
        correct:
            tally.correct +
            one(predicted === (violation ? "violation" : "clean")),
        uncertain: tally.uncertain + one(predicted === "uncertain"),
        falsePositives:
            tally.falsePositives + one(!violation && predicted === "violation"),
        misses: tally.misses + one(violation && predicted === "clean"),
        answeredViolations: tally.answeredViolations + one(violation),
        answeredClean: tally.answeredClean + one(!violation),
    };
};

const tallyBy = (
    records: readonly ResultRecord[],
    key: (record: ResultRecord) => string,
) =>
    [...new Set(records.map(key))]
        .toSorted()
        .map(
            (group) =>
                [
                    group,
                    records
                        .filter((record) => key(record) === group)
                        .reduce(tallied, EMPTY_TALLY),
                ] as const,
        );

export type ResultSummary = {
    overall: Tally;
    byLabel: readonly (readonly [string, Tally])[];
    byLanguage: readonly (readonly [string, Tally])[];
    byRule: readonly (readonly [string, Tally])[];
    models: readonly (readonly [string, number])[];
    httpRequests: number;
    requestBodyBytes: number;
    usage: UsageTotals;
    unknownUsageRecords: number;
};

const modelOf = ({ evaluation }: ResultRecord) =>
    evaluation.status === "answered"
        ? `${evaluation.providerId}/${evaluation.reportedModel}`
        : "error";

type UsageTotals = Readonly<Record<string, { input: number; output: number }>>;

/** Sums known usage per unit across ledgers; units keep their first-seen order. */
const totalUsage = (usages: readonly UsageTotals[]): UsageTotals => {
    const totals = new Map<string, { input: number; output: number }>();
    for (const usage of usages) {
        for (const [unit, { input, output }] of Object.entries(usage)) {
            const total = totals.get(unit) ?? { input: 0, output: 0 };
            totals.set(unit, {
                input: total.input + input,
                output: total.output + output,
            });
        }
    }
    return Object.fromEntries(totals);
};

export const summarizeResults = (
    records: readonly ResultRecord[],
): ResultSummary => {
    const attempts = records.map(({ evaluation }) => evaluation.attempts);
    return {
        overall: records.reduce(tallied, EMPTY_TALLY),
        byLabel: tallyBy(records, ({ sample }) => sample.label),
        byLanguage: tallyBy(records, ({ sample }) => sample.language),
        byRule: tallyBy(records, ({ sample }) => sample.rule),
        models: tallyBy(records, modelOf).map(
            ([model, tally]) => [model, tally.samples] as const,
        ),
        httpRequests: attempts.reduce(
            (sum, { requestBodyBytes }) => sum + requestBodyBytes.length,
            0,
        ),
        requestBodyBytes: attempts.reduce(
            (sum, { requestBodyBytes }) =>
                sum + requestBodyBytes.reduce((bytes, size) => bytes + size, 0),
            0,
        ),
        usage: totalUsage(
            attempts.flatMap(({ ledger }) =>
                ledger?.usage ? [ledger.usage] : [],
            ),
        ),
        unknownUsageRecords: attempts.filter(
            ({ ledger }) =>
                ledger === null ||
                ledger.usage === null ||
                ledger.unknownUsage > 0,
        ).length,
    };
};

const percent = (count: number, total: number) =>
    total === 0 ? "-" : `${((100 * count) / total).toFixed(1)}%`;

const tallyRow = (group: string, tally: Tally) =>
    `| ${group} | ${tally.samples} | ${tally.errors} | ${percent(tally.correct, tally.answered)} | ${percent(tally.uncertain, tally.answered)} | ${tally.falsePositives}/${tally.answeredClean} | ${tally.misses}/${tally.answeredViolations} |`;

const TABLE_HEADER = [
    "| Group | Samples | ERROR | Accuracy | UNCERTAIN | False positives | Misses |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
];

const table = (rows: readonly (readonly [string, Tally])[]) => [
    ...TABLE_HEADER,
    ...rows.map(([group, tally]) => tallyRow(group, tally)),
];

/** Markdown tables: overall, by label, by language, and by rule. */
export const renderSummary = (summary: ResultSummary) => [
    ...table([["overall", summary.overall], ...summary.byLabel]),
    "",
    ...table(summary.byLanguage),
    "",
    ...table(summary.byRule),
    "",
    `Models: ${summary.models.map(([model, count]) => `${model} (${count})`).join(", ")}`,
    `HTTP requests: ${summary.httpRequests}; request body bytes: ${summary.requestBodyBytes}`,
    `Known usage: ${
        Object.entries(summary.usage)
            .map(
                ([unit, { input, output }]) =>
                    `${unit} input ${input} / output ${output}`,
            )
            .join(", ") || "none"
    }; records with unknown usage: ${summary.unknownUsageRecords}`,
];
