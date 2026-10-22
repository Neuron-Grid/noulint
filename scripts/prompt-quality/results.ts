import {
    DATASET_SPLITS,
    type Dataset,
    type DatasetSplit,
    type LoadedSample,
    SAMPLE_LABELS,
    type SampleLabel,
} from "@/scripts/prompt-quality/dataset.ts";
import {
    predictionFor,
    type SampleEvaluation,
} from "@/scripts/prompt-quality/evaluate.ts";
import { DEFAULT_AUDIT_RULE_IDS } from "@/src/audit/audit-rules.ts";
import { hashJson } from "@/src/audit/coverage.ts";
import type { ReviewLocation } from "@/src/audit/details/model.ts";
import {
    buildDetailWork,
    DETAIL_FOCUS_POLICY,
    plannedQuestions,
} from "@/src/audit/details/questions.ts";
import type { ReviewInput } from "@/src/audit/input.ts";
import { PROJECT_QUESTIONS, QUESTIONS } from "@/src/audit/rules.ts";
import { buildReviewState } from "@/src/audit/state.ts";
import { parseStrictJson } from "@/src/audit/strict-json.ts";
import { classify } from "@/src/reporting/analysis.ts";

/**
 * One JSONL line per evaluated sample, and the summary over a complete split.
 * Records carry the prompt fingerprints and sample content hash so a summary
 * can refuse stale labels or a mixture of prompt versions.
 */

export const RESULT_SCHEMA = "noulint-prompt-quality/v2";
/** Records written before the change and detail fingerprints were recorded. */
const LEGACY_RESULT_SCHEMA = "noulint-prompt-quality/v1";

/**
 * The project fingerprint identifies the measured prompt. The change and
 * detail fingerprints identify prompts that sample runs never send, so a
 * record still names the version of every evaluation prompt it ran with.
 */
export type PromptFingerprints = {
    promptFingerprint: string;
    changePromptFingerprint: string;
    detailPromptFingerprint: string;
};

type RecordFields = {
    runId: string;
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

export type CurrentResultRecord = RecordFields &
    PromptFingerprints & { schema: typeof RESULT_SCHEMA };

/** A record without change and detail fingerprints; summaries still read it. */
export type LegacyResultRecord = RecordFields &
    Pick<PromptFingerprints, "promptFingerprint"> & {
        schema: typeof LEGACY_RESULT_SCHEMA;
    };

export type ResultRecord = CurrentResultRecord | LegacyResultRecord;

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

/** A source-free diff input; its change label appears in the task sentence. */
const EMPTY_CHANGE: ReviewInput = {
    ...EMPTY_PROJECT,
    source: "diff",
    labels: { ...EMPTY_PROJECT.labels, change: "git diff" },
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

/** Hash of the change questions and the source-free state of an unpartitioned diff review. */
export const changePromptFingerprint = () =>
    hashJson({
        questions: QUESTIONS,
        state: buildReviewState(EMPTY_CHANGE, { partitioned: false }),
    });

/** Review targets of the detail fingerprint and the side of their synthetic candidate. */
const DETAIL_TARGETS: readonly {
    input: ReviewInput;
    side: ReviewLocation["side"];
}[] = [
    { input: EMPTY_PROJECT, side: "project" },
    { input: EMPTY_CHANGE, side: "new" },
];

/** One rule's candidate questions for the target's fixed synthetic candidate. */
const syntheticDetailQuestions = (
    { input, side }: (typeof DETAIL_TARGETS)[number],
    rule: string,
) => {
    const work = buildDetailWork({
        scope: {
            index: 1,
            input,
            result: {
                answers: {},
                model: "synthetic-model",
                usage: { input_tokens: 0, output_tokens: 0 },
            },
            partitioned: false,
        },
        row: { rule, probability: 1, status: "BLOCK", channel: "error" },
    });
    const candidate = {
        id: "c1",
        locations: [{ path: "candidate.txt", side, startLine: 1, endLine: 1 }],
        content: "candidate content\n",
    };
    return plannedQuestions({ ...work, candidates: [candidate] }).map(
        ({ id, question }) => ({ id, question }),
    );
};

/**
 * What the detail fingerprint hashes: for the project and diff targets, the
 * generated candidate questions of every audited rule for one fixed synthetic
 * candidate, and the source-free unpartitioned detail state.
 */
export const detailPromptInput = () =>
    DETAIL_TARGETS.map((target) => ({
        source: target.input.source,
        questions: DEFAULT_AUDIT_RULE_IDS.flatMap((rule) =>
            syntheticDetailQuestions(target, rule),
        ),
        state: buildReviewState(
            target.input,
            { partitioned: false },
            DETAIL_FOCUS_POLICY,
        ),
    }));

export const detailPromptFingerprint = () => hashJson(detailPromptInput());

export const promptFingerprints = (): PromptFingerprints => ({
    promptFingerprint: promptFingerprint(),
    changePromptFingerprint: changePromptFingerprint(),
    detailPromptFingerprint: detailPromptFingerprint(),
});

export const resultRecord = (
    run: Readonly<{ runId: string } & PromptFingerprints>,
    sample: LoadedSample,
    evaluation: SampleEvaluation,
): CurrentResultRecord => ({
    schema: RESULT_SCHEMA,
    runId: run.runId,
    promptFingerprint: run.promptFingerprint,
    changePromptFingerprint: run.changePromptFingerprint,
    detailPromptFingerprint: run.detailPromptFingerprint,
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

/** Report metadata stays on one line and cannot inject terminal control sequences. */
const isResultMetadata = (value: unknown): value is string =>
    typeof value === "string" &&
    value.trim().length > 0 &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);

const isProbability = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1;

const isCount = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Usage may be fractional (for example credits), but must remain safely representable. */
const isUsageQuantity = (value: unknown) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER;

const isUsage = (value: unknown) =>
    value === null ||
    (isRecord(value) &&
        Object.entries(value).every(
            ([name, unit]) =>
                isResultMetadata(name) &&
                isRecord(unit) &&
                isUsageQuantity(unit["input"]) &&
                isUsageQuantity(unit["output"]),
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
            value["classification"] === classify(value["probability"]) &&
            value["prediction"] ===
                predictionFor(classify(value["probability"])) &&
            isResultMetadata(value["providerId"]) &&
            isResultMetadata(value["reportedModel"])));

const isSampleReference = (value: unknown) =>
    isRecord(value) &&
    isResultMetadata(value["id"]) &&
    isResultMetadata(value["rule"]) &&
    SAMPLE_LABELS.some((label) => label === value["label"]) &&
    isResultMetadata(value["language"]) &&
    DATASET_SPLITS.some((split) => split === value["split"]) &&
    isResultMetadata(value["contentHash"]);

const hasRecordFields = (value: Record<string, unknown>) =>
    isResultMetadata(value["runId"]) &&
    isResultMetadata(value["promptFingerprint"]) &&
    isSampleReference(value["sample"]) &&
    isEvaluation(value["evaluation"]);

/** A current record must name all three fingerprints; a legacy record names only the project one. */
const isResultRecord = (value: unknown): value is ResultRecord =>
    isRecord(value) &&
    hasRecordFields(value) &&
    (value["schema"] === LEGACY_RESULT_SCHEMA ||
        (value["schema"] === RESULT_SCHEMA &&
            isResultMetadata(value["changePromptFingerprint"]) &&
            isResultMetadata(value["detailPromptFingerprint"])));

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

/** A current record's change or detail fingerprint; null for a legacy record. */
const recordedFingerprint =
    (key: "changePromptFingerprint" | "detailPromptFingerprint") =>
    (record: ResultRecord): string | null =>
        record.schema === RESULT_SCHEMA ? record[key] : null;

/** Every identified prompt, with the name used in coverage issues. */
const PROMPT_IDENTITIES: readonly {
    prompt: string;
    name: string;
    of: (record: ResultRecord) => string | null;
}[] = [
    {
        prompt: "project",
        name: "prompt fingerprint",
        of: ({ promptFingerprint }) => promptFingerprint,
    },
    {
        prompt: "change",
        name: "change prompt fingerprint",
        of: recordedFingerprint("changePromptFingerprint"),
    },
    {
        prompt: "detail",
        name: "detail prompt fingerprint",
        of: recordedFingerprint("detailPromptFingerprint"),
    },
];

/** Distinct values of each identified prompt's fingerprint, in first-seen order. */
const fingerprintsOf = (records: readonly ResultRecord[]) =>
    PROMPT_IDENTITIES.map(
        ({ prompt, name, of }) =>
            [prompt, name, [...new Set(records.map(of))]] as const,
    );

/**
 * Each record must name a current sample of the split with unchanged label and
 * content, at most once, and all records must agree on every prompt
 * fingerprint. A legacy record's unrecorded change and detail fingerprints
 * count as one more value.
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
            ...fingerprintsOf(records)
                .filter(([, , values]) => values.length > 1)
                .map(([, name]) => `records come from more than one ${name}`),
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
    /** Each identified prompt's distinct fingerprints; null stands for legacy records. */
    fingerprints: readonly (readonly [string, readonly (string | null)[]])[];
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
            const next = {
                input: total.input + input,
                output: total.output + output,
            };
            if (!isUsageQuantity(next.input) || !isUsageQuantity(next.output))
                throw new RangeError(
                    "Result usage totals exceed the safe numeric range.",
                );
            totals.set(unit, next);
        }
    }
    return Object.fromEntries(totals);
};

export const summarizeResults = (
    records: readonly ResultRecord[],
): ResultSummary => {
    const attempts = records.map(({ evaluation }) => evaluation.attempts);
    const summary = {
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
        fingerprints: fingerprintsOf(records).map(
            ([prompt, , values]) => [prompt, values] as const,
        ),
    };
    if (!isCount(summary.requestBodyBytes))
        throw new RangeError(
            "Result request body bytes exceed the safe integer range.",
        );
    return summary;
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
    `Prompt fingerprints: ${summary.fingerprints
        .map(
            ([prompt, values]) =>
                `${prompt} ${values.map((value) => value ?? "not recorded").join(", ") || "none"}`,
        )
        .join("; ")}`,
];
