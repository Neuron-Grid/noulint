import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ReviewInputCollectionOptions } from "@/src/adapters/source/options.ts";
import type { ReviewInput, ReviewSourceName } from "@/src/audit/input.ts";
import { settle } from "@/src/shared/async.ts";

const RUNS = 5;
const SOURCES = ["project", "working-tree", "staged"] as const;
const WORKLOADS = [
    { name: "small-1", files: 1, bytesPerFile: 1024 },
    { name: "medium-64", files: 64, bytesPerFile: 1024 },
    { name: "many-512-tiny", files: 512, bytesPerFile: 64 },
    { name: "many-1024-tiny", files: 1024, bytesPerFile: 64 },
    { name: "many-4096-tiny", files: 4096, bytesPerFile: 64 },
    { name: "many-8192-tiny", files: 8192, bytesPerFile: 64 },
    { name: "many-16384-tiny", files: 16384, bytesPerFile: 64 },
    { name: "many-1024-4KiB", files: 1024, bytesPerFile: 4096 },
    { name: "many-4096-4KiB", files: 4096, bytesPerFile: 4096 },
    { name: "many-1024-64KiB", files: 1024, bytesPerFile: 64 * 1024 },
    { name: "medium-256-64KiB", files: 256, bytesPerFile: 64 * 1024 },
    { name: "few-large-8x1MiB", files: 8, bytesPerFile: 1024 * 1024 },
    { name: "few-large-32x1MiB", files: 32, bytesPerFile: 1024 * 1024 },
] as const;

type Collector = (
    cwd: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions,
    concurrency: number,
) => ReviewInput | Promise<ReviewInput>;

const fail = (message: string) => {
    throw new Error(message);
};

const failureMessage = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

const runWithCleanup = async <T>(
    operation: () => T | Promise<T>,
    cleanup: () => void,
) => {
    const result = await settle(operation);
    const cleaned = await settle(cleanup);
    if (!result.ok) {
        if (!cleaned.ok)
            throw new AggregateError(
                [result.error, cleaned.error],
                `${failureMessage(result.error)}; cleanup failed: ${failureMessage(cleaned.error)}`,
                { cause: result.error },
            );
        throw result.error;
    }
    if (!cleaned.ok) throw cleaned.error;
    return result.value;
};

const addArgument = (
    values: Map<string, string>,
    args: readonly string[],
    position: number,
) => {
    const argument = args[position];
    if (argument === undefined) return fail("Missing argument.");
    if (!argument.startsWith("--"))
        return fail(`Unexpected argument: ${argument}`);
    if (["--help", "--sample", "--warmup"].includes(argument)) {
        values.set(argument.slice(2), "true");
        return 0;
    }
    const value = args[position + 1];
    if (value === undefined || value.startsWith("--"))
        return fail(`Missing value for ${argument}`);
    values.set(argument.slice(2), value);
    return 1;
};

export const argumentsOf = (args: readonly string[]) => {
    const values = new Map<string, string>();
    for (let position = 0; position < args.length; position += 1)
        position += addArgument(values, args, position);
    return values;
};

const sourceValue = (value: string | undefined) => {
    if (value === undefined) return "all" as const;
    const source = SOURCES.find((candidate) => candidate === value);
    if (source !== undefined) return source;
    return fail(`Unsupported source: ${value}`);
};

const workloadValue = (value: string | undefined) => {
    if (value === undefined || WORKLOADS.some(({ name }) => name === value))
        return value ?? "all";
    return fail(`Unsupported workload: ${value}`);
};

const positiveInteger = (value: string, name: string) => {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1)
        return fail(`--${name} must be a positive integer.`);
    return parsed;
};

export const cleanEnvironment = (source: Readonly<NodeJS.ProcessEnv>) => {
    const environment: Record<string, string> = {};
    for (const [name, value] of Object.entries(source)) {
        if (value !== undefined && !name.toUpperCase().startsWith("GIT_"))
            environment[name] = value;
    }
    return environment;
};

const isolatedGitEnvironment = () => {
    const root = mkdtempSync(join(tmpdir(), "noulint-source-bench-git-"));
    try {
        const xdgConfigHome = join(root, "xdg");
        const globalConfig = join(root, "global.gitconfig");
        mkdirSync(xdgConfigHome);
        writeFileSync(globalConfig, "");
        return {
            environment: {
                ...cleanEnvironment(process.env),
                GIT_ATTR_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: globalConfig,
                GIT_CONFIG_NOSYSTEM: "1",
                XDG_CONFIG_HOME: xdgConfigHome,
            },
            cleanup: () => rmSync(root, { recursive: true, force: true }),
        };
    } catch (error) {
        try {
            rmSync(root, { recursive: true, force: true });
        } catch {
            // Preserve the setup error.
        }
        throw error;
    }
};

const git = (
    cwd: string,
    args: string[],
    environment: Record<string, string>,
) => {
    const result = Bun.spawnSync(["git", ...args], {
        cwd,
        env: environment,
        stdout: "pipe",
        stderr: "pipe",
    });
    if (result.exitCode !== 0)
        fail(`git ${args[0] ?? ""} failed: ${result.stderr.toString("utf8")}`);
    return result.stdout;
};

const payloadFor = (index: number, bytes: number, revision: string) => {
    const prefix = `export const value${index} = "${revision}-`;
    const suffix = `";\n`;
    const paddingBytes = Math.max(
        0,
        bytes - Buffer.byteLength(prefix + suffix),
    );
    return `${prefix}${"x".repeat(paddingBytes)}${suffix}`;
};

const writeRevision = (
    root: string,
    workload: (typeof WORKLOADS)[number],
    revision: string,
) => {
    for (let index = 0; index < workload.files; index += 1) {
        const path = join(root, `file-${index.toString().padStart(4, "0")}.ts`);
        writeFileSync(path, payloadFor(index, workload.bytesPerFile, revision));
    }
};

const createRepository = (
    workload: (typeof WORKLOADS)[number],
    source: Exclude<ReviewSourceName, "diff">,
    environment: Record<string, string>,
) => {
    const root = mkdtempSync(join(tmpdir(), "noulint-source-bench-"));
    try {
        git(root, ["init", "--quiet"], environment);
        writeRevision(root, workload, "base");
        git(root, ["add", "."], environment);
        git(
            root,
            [
                "-c",
                "user.name=Noulint Benchmark",
                "-c",
                "user.email=benchmark@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--quiet",
                "-m",
                "base",
            ],
            environment,
        );
        writeRevision(root, workload, "staged");
        if (source === "staged") git(root, ["add", "."], environment);
        writeRevision(root, workload, "working");
        return root;
    } catch (error) {
        try {
            rmSync(root, { recursive: true, force: true });
        } catch {
            // Preserve the fixture setup error.
        }
        throw error;
    }
};

const resolveCollector = async (modulePath: string, name: string) => {
    const moduleUrl = pathToFileURL(resolve(modulePath)).href;
    const loaded = (await import(moduleUrl)) as {
        collectReviewInput?: Collector;
        collectReviewInputAsync?: Collector;
    };
    const collector =
        name === "async"
            ? loaded.collectReviewInputAsync
            : loaded.collectReviewInput;
    if (collector === undefined)
        return fail(
            `Collector export for --collector ${name} was not found in ${modulePath}`,
        );
    return collector;
};

const snapshotForHash = (input: ReviewInput) => {
    const snapshot = input.snapshot;
    if (snapshot === undefined) return undefined;
    return {
        version: snapshot.version,
        source: snapshot.source,
        expectedSources: snapshot.expectedSources,
        files: snapshot.files.map(({ path, contentHash }) => ({
            path,
            contentHash,
        })),
        exclusions: snapshot.exclusions.map(
            ({ path, reason, policy, detail, contentHash }) => ({
                path,
                reason,
                ...(policy === undefined ? {} : { policy }),
                ...(detail === undefined ? {} : { detail }),
                ...(contentHash === undefined ? {} : { contentHash }),
            }),
        ),
        diffHash: snapshot.diffHash,
        ...(snapshot.indexTreeHash === undefined
            ? {}
            : { indexTreeHash: snapshot.indexTreeHash }),
    };
};

const resultHash = (input: ReviewInput) => {
    const { snapshot: _snapshot, ...result } = input;
    return createHash("sha256")
        .update(JSON.stringify({ ...result, snapshot: snapshotForHash(input) }))
        .digest("hex");
};

const milliseconds = (microseconds: number) => microseconds / 1000;

const sample = async (settings: {
    root: string;
    source: Exclude<ReviewSourceName, "diff">;
    collector: Collector;
    warmup: boolean;
    concurrency: number;
}) => {
    const { root, source, collector, warmup, concurrency } = settings;
    const collect = () =>
        collector(root, source, { completeContext: true }, concurrency);
    if (warmup) {
        await collect();
        return undefined;
    }
    const before = process.resourceUsage();
    const started = performance.now();
    const input = await collect();
    const wallMs = performance.now() - started;
    const after = process.resourceUsage();
    return {
        wallMs,
        cpuMs: milliseconds(
            after.userCPUTime -
                before.userCPUTime +
                after.systemCPUTime -
                before.systemCPUTime,
        ),
        maxRssPlatformUnits: after.maxRSS,
        resultHash: resultHash(input),
    };
};

const median = (values: number[]) => {
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
        ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
        : (sorted[middle] ?? 0);
};

const runSample = async (
    options: Map<string, string>,
    availableCpus: number,
) => {
    const root = options.get("root");
    const source = options.get("source");
    const modulePath = options.get("collector-module");
    const collectorName = options.get("collector");
    if (root === undefined || source === undefined || modulePath === undefined)
        return fail(
            "Sample mode requires --root, --source, and --collector-module.",
        );
    if (collectorName !== "sync" && collectorName !== "async")
        return fail(`Unsupported collector: ${collectorName}`);
    const concurrency = positiveInteger(
        options.get("cpus") ?? String(availableCpus),
        "cpus",
    );
    const collector = await resolveCollector(modulePath, collectorName);
    const selectedSource = SOURCES.find((candidate) => candidate === source);
    if (selectedSource === undefined)
        return fail(`Unsupported source: ${source}`);
    const result = await sample({
        root,
        source: selectedSource,
        collector,
        warmup: options.has("warmup"),
        concurrency,
    });
    if (result !== undefined)
        process.stdout.write(`${JSON.stringify(result)}\n`);
};

const measure = (sample: {
    scriptPath: string;
    root: string;
    source: Exclude<ReviewSourceName, "diff">;
    collector: "sync" | "async";
    modulePath: string;
    cpus: number;
    environment: Record<string, string>;
    warmup?: boolean;
}) => {
    const args = [
        process.execPath,
        "--no-env-file",
        sample.scriptPath,
        "--sample",
        "--root",
        sample.root,
        "--source",
        sample.source,
        "--collector",
        sample.collector,
        "--collector-module",
        sample.modulePath,
        "--cpus",
        String(sample.cpus),
        ...(sample.warmup === true ? ["--warmup"] : []),
    ];
    const result = Bun.spawnSync(args, {
        env: sample.environment,
        stdout: "pipe",
        stderr: "pipe",
    });
    if (result.exitCode !== 0)
        fail(`Benchmark child failed: ${result.stderr.toString("utf8")}`);
    return sample.warmup === true
        ? undefined
        : (JSON.parse(result.stdout.toString("utf8")) as {
              wallMs: number;
              cpuMs: number;
              maxRssPlatformUnits: number;
              resultHash: string;
          });
};

export const selectRunOptions = (
    options: Map<string, string>,
    availableCpus: number,
    baseDirectory: string,
) => {
    if (!isAbsolute(baseDirectory))
        return fail("Benchmark base directory must be absolute.");
    const chosenSource = sourceValue(options.get("source"));
    const chosenWorkload = workloadValue(options.get("workload"));
    const collector = options.get("collector") ?? "compare";
    const modulePath = resolve(
        baseDirectory,
        options.get("collector-module") ?? "src/review/source.ts",
    );
    const baselineModule = resolve(
        baseDirectory,
        options.get("baseline-module") ?? modulePath,
    );
    const cpus = positiveInteger(
        options.get("cpus") ?? String(availableCpus),
        "cpus",
    );
    const runs = positiveInteger(options.get("runs") ?? String(RUNS), "runs");
    if (
        collector !== "compare" &&
        collector !== "sync" &&
        collector !== "async"
    )
        return fail("--collector must be compare, sync, or async.");
    return {
        chosenSource,
        chosenWorkload,
        collector,
        modulePath,
        baselineModule,
        cpus,
        runs,
    };
};

type BenchmarkSample = {
    wallMs: number;
    cpuMs: number;
    maxRssPlatformUnits: number;
    resultHash: string;
};

type CollectorChoice = { name: "sync" | "async"; modulePath: string };

const collectorsFor = (selection: ReturnType<typeof selectRunOptions>) => {
    if (selection.collector === "sync")
        return [{ name: "sync" as const, modulePath: selection.modulePath }];
    if (selection.collector === "async")
        return [{ name: "async" as const, modulePath: selection.modulePath }];
    return [
        { name: "sync" as const, modulePath: selection.baselineModule },
        { name: "async" as const, modulePath: selection.modulePath },
    ];
};

const runPair = (input: {
    collectors: CollectorChoice[];
    samples: Record<"sync" | "async", BenchmarkSample[]>;
    scriptPath: string;
    root: string;
    source: Exclude<ReviewSourceName, "diff">;
    run: number;
    cpus: number;
    environment: Record<string, string>;
}) => {
    const {
        collectors,
        samples,
        scriptPath,
        root,
        source,
        run,
        cpus,
        environment,
    } = input;
    const options = (collector: CollectorChoice, warmup: boolean) => ({
        scriptPath,
        root,
        source,
        collector: collector.name,
        modulePath: collector.modulePath,
        cpus,
        environment,
        warmup,
    });
    for (const collector of collectors) measure(options(collector, true));
    const order = run % 2 === 0 ? collectors : [...collectors].reverse();
    for (const collector of order) {
        const measured = measure(options(collector, false));
        if (measured === undefined)
            return fail("Measured collector returned no result.");
        samples[collector.name].push(measured);
    }
    if (
        collectors.length === 2 &&
        samples.sync.at(-1)?.resultHash !== samples.async.at(-1)?.resultHash
    )
        return fail("Sync and async results differ for this fixture.");
};

const summaryFor = (samples: BenchmarkSample[]) => ({
    resultHash: samples[0]?.resultHash ?? null,
    medianWallMs: median(samples.map(({ wallMs }) => wallMs)),
    medianCpuMs: median(samples.map(({ cpuMs }) => cpuMs)),
    medianMaxRssPlatformUnits: median(
        samples.map(({ maxRssPlatformUnits }) => maxRssPlatformUnits),
    ),
    samples,
});

const reportScenario = (scenario: {
    scriptPath: string;
    root: string;
    workload: (typeof WORKLOADS)[number];
    source: Exclude<ReviewSourceName, "diff">;
    selection: ReturnType<typeof selectRunOptions>;
    environment: Record<string, string>;
}) => {
    const { scriptPath, root, workload, source, selection, environment } =
        scenario;
    const collectors = collectorsFor(selection);
    const samples = { sync: [], async: [] } as Record<
        "sync" | "async",
        BenchmarkSample[]
    >;
    for (let run = 0; run < selection.runs; run += 1)
        runPair({
            collectors,
            samples,
            scriptPath,
            root,
            source,
            run,
            cpus: selection.cpus,
            environment,
        });
    const collectorsReport = {
        sync: collectors.some(({ name }) => name === "sync")
            ? summaryFor(samples.sync)
            : null,
        async: collectors.some(({ name }) => name === "async")
            ? summaryFor(samples.async)
            : null,
    };
    return {
        workload: workload.name,
        files: workload.files,
        bytesPerFile: workload.bytesPerFile,
        source,
        runs: selection.runs,
        warmup: "A separate fresh child warms filesystem page cache for each collector. Each measured collection uses a fresh child, so per-collection Worker startup is included.",
        collectors: collectorsReport,
        resultsMatch:
            selection.collector !== "compare" ||
            collectorsReport.sync?.resultHash ===
                collectorsReport.async?.resultHash,
    };
};

const createReport = (
    selection: ReturnType<typeof selectRunOptions>,
    scenarios: ReturnType<typeof reportScenario>[],
    environment: Record<string, string>,
) => ({
    version: 1,
    collector: selection.collector,
    collectorModule: selection.modulePath,
    baselineModule: selection.baselineModule,
    cpus: selection.cpus,
    bunVersion: Bun.version,
    platform: process.platform,
    architecture: process.arch,
    gitRevision: git(process.cwd(), ["rev-parse", "HEAD"], environment)
        .toString("utf8")
        .trim(),
    counts: {
        fileReads: null,
        parseCalls: null,
        workerStarts: null,
        note: "The public collection result does not expose read, parse, or worker counters.",
    },
    scenarios,
});

const run = async (
    options: Map<string, string>,
    availableCpus: number,
    baseDirectory: string,
) => {
    const selection = selectRunOptions(options, availableCpus, baseDirectory);
    const workloads = WORKLOADS.filter(
        ({ name }) =>
            selection.chosenWorkload === "all" ||
            name === selection.chosenWorkload,
    );
    const sources = SOURCES.filter(
        (source) =>
            selection.chosenSource === "all" ||
            source === selection.chosenSource,
    );
    const scriptPath = resolve(Bun.main);
    const gitIsolation = isolatedGitEnvironment();
    await runWithCleanup(async () => {
        const reports = [];
        for (const workload of workloads) {
            for (const source of sources) {
                const root = createRepository(
                    workload,
                    source,
                    gitIsolation.environment,
                );
                reports.push(
                    await runWithCleanup(
                        () =>
                            reportScenario({
                                scriptPath,
                                root,
                                workload,
                                source,
                                selection,
                                environment: gitIsolation.environment,
                            }),
                        () => rmSync(root, { recursive: true, force: true }),
                    ),
                );
            }
        }
        process.stdout.write(
            `${JSON.stringify(
                createReport(selection, reports, gitIsolation.environment),
                null,
                2,
            )}\n`,
        );
    }, gitIsolation.cleanup);
};

const help = `Usage: bun --no-env-file scripts/benchmark-source-collection.ts [options]

Options:
  --collector compare|sync|async  Compare both on one fixture (default: compare)
  --collector-module PATH         Import the current collector module (default: src/review/source.ts)
  --baseline-module PATH          Import baseline collectReviewInput for compare mode
  --source project|working-tree|staged
  --cpus NUMBER                    Worker CPU budget (default: availableParallelism)
  --workload small-1|medium-64|many-512-tiny|many-1024-tiny|many-4096-tiny|many-8192-tiny|many-16384-tiny|many-1024-4KiB|many-4096-4KiB|many-1024-64KiB|medium-256-64KiB|few-large-8x1MiB|few-large-32x1MiB
  --runs NUMBER                   Fresh measurement pairs (default: 5)
  --help

The harness stages files before changing the working tree. Staged mode reads
staged bytes; project and working-tree modes read current bytes. A separate
warmup child warms filesystem cache, then each collector is measured in a fresh
child process. Per-collection Worker startup is included. Provider calls are not made.
Fixture Git commands and collector children use isolated Git configuration; HOME is unchanged.
`;

const main = async () => {
    const availableCpus = availableParallelism();
    const options = argumentsOf(Bun.argv.slice(2));
    if (options.has("help")) {
        process.stdout.write(help);
        return;
    }
    if (options.has("sample")) {
        await runSample(options, availableCpus);
        return;
    }
    await run(options, availableCpus, process.cwd());
};

if (import.meta.main) {
    try {
        await main();
    } catch (error) {
        process.stderr.write(`${failureMessage(error)}\n`);
        process.exitCode = 1;
    }
}
