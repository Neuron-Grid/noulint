import { gitRevision } from "@/scripts/benchmark/fixture.ts";
import { runPair } from "@/scripts/benchmark/measure.ts";
import type {
    BenchmarkSample,
    BenchmarkSource,
    RuntimeInfo,
    Workload,
} from "@/scripts/benchmark/model.ts";
import type { RunSelection } from "@/scripts/benchmark/options.ts";
import { median } from "@/scripts/benchmark/shared.ts";

const collectorsFor = (selection: RunSelection) => {
    if (selection.collector === "sync")
        return [{ name: "sync" as const, modulePath: selection.modulePath }];
    if (selection.collector === "async")
        return [{ name: "async" as const, modulePath: selection.modulePath }];
    return [
        { name: "sync" as const, modulePath: selection.baselineModule },
        { name: "async" as const, modulePath: selection.modulePath },
    ];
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

export const reportScenario = (scenario: {
    execPath: string;
    scriptPath: string;
    cwd: string;
    root: string;
    workload: Workload;
    source: BenchmarkSource;
    selection: RunSelection;
    environment: Record<string, string>;
}) => {
    const {
        execPath,
        scriptPath,
        cwd,
        root,
        workload,
        source,
        selection,
        environment,
    } = scenario;
    const collectors = collectorsFor(selection);
    const samples = { sync: [], async: [] } as Record<
        "sync" | "async",
        BenchmarkSample[]
    >;
    for (let run = 0; run < selection.runs; run += 1)
        runPair({
            collectors,
            samples,
            execPath,
            scriptPath,
            cwd,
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

export const createReport = (
    selection: RunSelection,
    scenarios: ReturnType<typeof reportScenario>[],
    environment: Record<string, string>,
    runtime: RuntimeInfo,
) => ({
    version: 1,
    collector: selection.collector,
    collectorModule: selection.modulePath,
    baselineModule: selection.baselineModule,
    cpus: selection.cpus,
    bunVersion: runtime.bunVersion,
    platform: runtime.platform,
    architecture: runtime.architecture,
    gitRevision: gitRevision(runtime.cwd, environment),
    counts: {
        fileReads: null,
        parseCalls: null,
        workerStarts: null,
        note: "The public collection result does not expose read, parse, or worker counters.",
    },
    scenarios,
});

export const help = `Usage: bun --no-env-file scripts/benchmark-source-collection.ts [options]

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
