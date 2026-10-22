import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
    checkDataset,
    DATASET_SPLITS,
    type Dataset,
    type DatasetSplit,
    type LoadedSample,
    nodeDatasetReader,
    samplesInSplit,
} from "@/scripts/prompt-quality/dataset.ts";
import {
    evaluateSample,
    type SampleEvaluation,
} from "@/scripts/prompt-quality/evaluate.ts";
import {
    checkResultCoverage,
    parseResultLines,
    promptFingerprints,
    renderSummary,
    resultRecord,
    summarizeResults,
} from "@/scripts/prompt-quality/results.ts";
import type { Fetch } from "@/src/adapters/providers/options.ts";
import { DEFAULT_AUDIT_RULE_IDS } from "@/src/audit/audit-rules.ts";
import { parseStrictJson } from "@/src/audit/strict-json.ts";
import { resolveApiConfig } from "@/src/config/environment.ts";
import type { ReviewConnectionOptions } from "@/src/config/model.ts";

const USAGE = `Usage:
  bun --no-env-file scripts/eval-prompt-quality.ts check
  bun --no-env-file scripts/eval-prompt-quality.ts plan --split dev|test|all [--experimental-provider]
  bun --no-env-file scripts/eval-prompt-quality.ts run --split dev|test --out <new.jsonl> [--sample <id>]... [--experimental-provider]
  bun --no-env-file scripts/eval-prompt-quality.ts summarize --split dev|test [--allow-partial] <results.jsonl>...

check      validates the dataset offline.
plan       sends nothing: a local stub answers every request, and the planned
           HTTP requests and request body bytes are reported per split.
run        sends real provider requests, selected and authenticated from the
           process environment exactly like the CLI, and appends one JSONL
           record per sample to a new file.
summarize  checks records against the current dataset and prints accuracy,
           UNCERTAIN rate, false positives, and misses by label, language, and rule,
           and the records' prompt fingerprints.`;

/** Consecutive provider errors after which a run stops instead of spending more requests. */
const MAX_CONSECUTIVE_ERRORS = 3;
const PLAN_CREDENTIAL = "prompt-quality-plan-only";
const PLAN_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";

type Output = { log: (line: string) => void; error: (line: string) => void };

export type EvaluationDependencies = Readonly<{
    datasetRoot: string;
    environment: NodeJS.ProcessEnv;
    transport: Fetch;
    now: () => Date;
    output: Output;
}>;

const OPTIONS = {
    split: { type: "string" },
    out: { type: "string" },
    sample: { type: "string", multiple: true },
    "experimental-provider": { type: "boolean" },
    "allow-partial": { type: "boolean" },
} as const;

const parseCommand = (args: readonly string[]) => {
    try {
        return parseArgs({
            args: [...args],
            options: OPTIONS,
            allowPositionals: true,
            strict: true,
        });
    } catch {
        return undefined;
    }
};

type Parsed = NonNullable<ReturnType<typeof parseCommand>>;

const isSplit = (value: unknown): value is DatasetSplit =>
    DATASET_SPLITS.some((split) => split === value);

const loadDataset = (root: string, output: Output): Dataset | undefined => {
    const checked = checkDataset(
        nodeDatasetReader(root),
        DEFAULT_AUDIT_RULE_IDS,
    );
    if (checked.ok) return checked.dataset;
    for (const issue of checked.issues) output.error(issue);
    output.error(`Dataset is invalid: ${checked.issues.length} issue(s).`);
    return undefined;
};

const runCheck = (dataset: Dataset, output: Output) => {
    const counts = DATASET_SPLITS.map(
        (split) => `${split} ${samplesInSplit(dataset, split).length}`,
    );
    output.log(
        `Dataset is valid: ${dataset.samples.length} samples (${counts.join(", ")}) in ${dataset.languages.map(({ id }) => id).join(", ")}; ${DEFAULT_AUDIT_RULE_IDS.length} rules × 2 labels covered per language and split.`,
    );
    return 0;
};

/** A local transport that answers every question with 0.5 and never sends anything. */
const planTransport: Fetch = async (input, init) => {
    const body = parseStrictJson(String(init?.body ?? ""));
    if (
        !body.ok ||
        typeof body.value !== "object" ||
        body.value === null ||
        !("questions" in body.value) ||
        !("model" in body.value) ||
        typeof body.value.questions !== "object" ||
        body.value.questions === null
    )
        return new Response("invalid plan request", { status: 400 });
    const result = {
        model: body.value.model,
        answers: Object.fromEntries(
            Object.keys(body.value.questions).map((id) => [
                id,
                { type: "noul", noul: 0.5 },
            ]),
        ),
        usage: { input_tokens: 0, output_tokens: 0 },
    };
    return input.includes("/ai/run/")
        ? Response.json({ success: true, errors: [], messages: [], result })
        : Response.json(result);
};

/** The environment's provider selection with placeholder credentials that are never sent. */
const planConnection = (
    connection: ReviewConnectionOptions,
): ReviewConnectionOptions =>
    connection.provider?.name === "cloudflare"
        ? {
              provider: {
                  ...connection.provider,
                  accountId: PLAN_ACCOUNT_ID,
                  apiToken: PLAN_CREDENTIAL,
              },
          }
        : {
              apiKey: PLAN_CREDENTIAL,
              ...(connection.apiUrl === undefined
                  ? {}
                  : { apiUrl: connection.apiUrl }),
          };

const evaluateAll = async (
    samples: readonly LoadedSample[],
    evaluate: (sample: LoadedSample) => Promise<SampleEvaluation>,
): Promise<SampleEvaluation[]> =>
    samples.reduce<Promise<SampleEvaluation[]>>(
        async (previous, sample) => [
            ...(await previous),
            await evaluate(sample),
        ],
        Promise.resolve([]),
    );

/** Plans one split through the full audit path with the local stub transport. */
const planSplit = async (
    dataset: Dataset,
    split: DatasetSplit,
    options: Readonly<{
        connection: ReviewConnectionOptions;
        experimentalOptIn: boolean;
    }>,
) => {
    const samples = samplesInSplit(dataset, split);
    const evaluations = await evaluateAll(samples, (sample) =>
        evaluateSample(sample, {
            ...options,
            transport: planTransport,
            ruleIds: DEFAULT_AUDIT_RULE_IDS,
        }),
    );
    const sizes = evaluations.flatMap(
        ({ attempts }) => attempts.requestBodyBytes,
    );
    return {
        line: `${split}: ${samples.length} samples, ${sizes.length} planned HTTP requests, ${sizes.reduce((sum, size) => sum + size, 0)} request body bytes (max ${Math.max(0, ...sizes)} per request), ${evaluations.filter(({ status }) => status === "error").length} local errors`,
        failed: evaluations.some(({ status }) => status === "error"),
    };
};

const runPlan = async (
    dataset: Dataset,
    parsed: Parsed,
    dependencies: EvaluationDependencies,
) => {
    const { split } = parsed.values;
    if (split !== "all" && !isSplit(split)) return undefined;
    const options = {
        connection: planConnection(resolveApiConfig(dependencies.environment)),
        experimentalOptIn: parsed.values["experimental-provider"] === true,
    };
    const splits: readonly DatasetSplit[] =
        split === "all" ? DATASET_SPLITS : [split];
    const plans = await splits.reduce<
        Promise<{ line: string; failed: boolean }[]>
    >(
        async (previous, name) => [
            ...(await previous),
            await planSplit(dataset, name, options),
        ],
        Promise.resolve([]),
    );
    for (const { line } of plans) dependencies.output.log(line);
    return plans.some(({ failed }) => failed) ? 1 : 0;
};

const progressLine = (
    index: number,
    total: number,
    sample: LoadedSample,
    evaluation: SampleEvaluation,
) =>
    `[${index + 1}/${total}] ${sample.id}: ${
        evaluation.status === "answered"
            ? `${evaluation.classification} ${evaluation.probability.toFixed(3)}`
            : `ERROR ${evaluation.message}`
    }`;

/** Selected samples of the split, in manifest order; unknown requested IDs are an error. */
const selectSamples = (
    dataset: Dataset,
    split: DatasetSplit,
    requested: readonly string[] | undefined,
) => {
    const samples = samplesInSplit(dataset, split);
    if (requested === undefined) return { samples, unknown: [] };
    return {
        samples: samples.filter(({ id }) => requested.includes(id)),
        unknown: requested.filter(
            (id) => !samples.some((sample) => sample.id === id),
        ),
    };
};

/**
 * Evaluates the samples in order, appending each record as it completes, and
 * stops after consecutive provider errors. Returns the number of errors.
 */
const appendEvaluations = async (
    descriptor: number,
    samples: readonly LoadedSample[],
    dependencies: EvaluationDependencies,
    experimentalOptIn: boolean,
) => {
    const connection = resolveApiConfig(dependencies.environment);
    const run = {
        runId: dependencies.now().toISOString(),
        ...promptFingerprints(),
    };
    const step = async (
        index: number,
        state: { errors: number; consecutive: number },
    ): Promise<{ errors: number; consecutive: number }> => {
        const sample = samples[index];
        if (sample === undefined || state.consecutive >= MAX_CONSECUTIVE_ERRORS)
            return state;
        const evaluation = await evaluateSample(sample, {
            connection,
            transport: dependencies.transport,
            experimentalOptIn,
            ruleIds: DEFAULT_AUDIT_RULE_IDS,
        });
        writeSync(
            descriptor,
            `${JSON.stringify(resultRecord(run, sample, evaluation))}\n`,
        );
        dependencies.output.log(
            progressLine(index, samples.length, sample, evaluation),
        );
        const failed = evaluation.status === "error";
        return step(index + 1, {
            errors: state.errors + (failed ? 1 : 0),
            consecutive: failed ? state.consecutive + 1 : 0,
        });
    };
    return step(0, { errors: 0, consecutive: 0 });
};

const runEvaluation = async (
    dataset: Dataset,
    parsed: Parsed,
    dependencies: EvaluationDependencies,
) => {
    const { split, out, sample } = parsed.values;
    if (!isSplit(split) || out === undefined) return undefined;
    const selected = selectSamples(dataset, split, sample);
    if (selected.unknown.length > 0 || selected.samples.length === 0) {
        dependencies.output.error(
            `No such ${split} samples: ${selected.unknown.join(", ") || "(none selected)"}`,
        );
        return 1;
    }
    const descriptor = openSync(out, "wx", 0o600);
    try {
        const state = await appendEvaluations(
            descriptor,
            selected.samples,
            dependencies,
            parsed.values["experimental-provider"] === true,
        );
        if (state.consecutive >= MAX_CONSECUTIVE_ERRORS)
            dependencies.output.error(
                `Stopped after ${MAX_CONSECUTIVE_ERRORS} consecutive errors; summarize reports the missing samples.`,
            );
        return state.errors === 0 ? 0 : 1;
    } finally {
        closeSync(descriptor);
    }
};

const runSummary = (
    dataset: Dataset,
    parsed: Parsed,
    dependencies: EvaluationDependencies,
) => {
    const { split } = parsed.values;
    const files = parsed.positionals.slice(1);
    if (!isSplit(split) || files.length === 0) return undefined;
    const parsedFiles = files.map((file) =>
        parseResultLines(readFileSync(file, "utf8"), file),
    );
    const records = parsedFiles.flatMap(({ records }) => records);
    const coverage = checkResultCoverage(records, dataset, split);
    const issues = [
        ...parsedFiles.flatMap(({ issues }) => issues),
        ...coverage.issues,
    ];
    for (const issue of issues) dependencies.output.error(issue);
    if (issues.length > 0) return 1;
    let summary: ReturnType<typeof summarizeResults>;
    try {
        summary = summarizeResults(records);
    } catch (error) {
        dependencies.output.error(String(error));
        return 1;
    }
    for (const line of renderSummary(summary)) dependencies.output.log(line);
    const total = samplesInSplit(dataset, split).length;
    dependencies.output.log(
        `Coverage: ${total - coverage.missing.length}/${total} ${split} samples; missing: ${coverage.missing.join(", ") || "none"}`,
    );
    return coverage.missing.length === 0 ||
        parsed.values["allow-partial"] === true
        ? 0
        : 1;
};

type Command = (
    dataset: Dataset,
    parsed: Parsed,
    dependencies: EvaluationDependencies,
) => number | undefined | Promise<number | undefined>;

/** Each command and whether it takes positional file arguments. */
const COMMANDS: Readonly<Record<string, { files: boolean; command: Command }>> =
    {
        check: {
            files: false,
            command: (dataset, _parsed, { output }) =>
                runCheck(dataset, output),
        },
        plan: { files: false, command: runPlan },
        run: { files: false, command: runEvaluation },
        summarize: { files: true, command: runSummary },
    };

/**
 * Runs one command and returns the process exit code. Credentials are read
 * from the given environment only by `run`; `plan` replaces them with
 * placeholders and a local transport.
 */
export const main = async (
    args: readonly string[],
    dependencies: EvaluationDependencies,
): Promise<number> => {
    const parsed = parseCommand(args);
    const entry =
        parsed === undefined
            ? undefined
            : Object.entries(COMMANDS).find(
                  ([name]) => name === parsed.positionals[0],
              )?.[1];
    if (
        parsed === undefined ||
        entry === undefined ||
        (!entry.files && parsed.positionals.length !== 1)
    ) {
        dependencies.output.error(USAGE);
        return 2;
    }
    const dataset = loadDataset(dependencies.datasetRoot, dependencies.output);
    if (dataset === undefined) return 2;
    const exitCode = await entry.command(dataset, parsed, dependencies);
    if (exitCode === undefined) dependencies.output.error(USAGE);
    return exitCode ?? 2;
};

if (import.meta.main) {
    process.exitCode = await main(process.argv.slice(2), {
        datasetRoot: join(import.meta.dir, "..", "eval", "prompt-quality"),
        environment: process.env,
        transport: (input, init) => fetch(input, init),
        now: () => new Date(),
        output: console,
    });
}
