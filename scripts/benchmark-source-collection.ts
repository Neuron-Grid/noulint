import { rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { resolve } from "node:path";

import {
    createRepository,
    isolatedGitEnvironment,
} from "@/scripts/benchmark/fixture.ts";
import { resolveCollector, sample } from "@/scripts/benchmark/measure.ts";
import {
    type BenchmarkSource,
    failureMessage,
    type RuntimeInfo,
    SOURCES,
    WORKLOADS,
    type Writer,
} from "@/scripts/benchmark/model.ts";
import {
    argumentsOf,
    positiveInteger,
    selectRunOptions,
} from "@/scripts/benchmark/options.ts";
import {
    createReport,
    help,
    reportScenario,
} from "@/scripts/benchmark/report.ts";
import { runWithCleanup } from "@/scripts/benchmark/shared.ts";

export { cleanEnvironment } from "@/scripts/benchmark/fixture.ts";
export { argumentsOf, selectRunOptions } from "@/scripts/benchmark/options.ts";

type Runtime = RuntimeInfo &
    Readonly<{
        availableCpus: number;
        baseDirectory: string;
        environment: Readonly<NodeJS.ProcessEnv>;
        execPath: string;
        scriptPath: string;
        tempRoot: string;
        write: Writer;
    }>;

const runSample = async (options: Map<string, string>, runtime: Runtime) => {
    const root = options.get("root");
    const source = options.get("source");
    const modulePath = options.get("collector-module");
    const collectorName = options.get("collector");
    if (root === undefined || source === undefined || modulePath === undefined)
        throw new Error(
            "Sample mode requires --root, --source, and --collector-module.",
        );
    if (collectorName !== "sync" && collectorName !== "async")
        throw new Error(`Unsupported collector: ${collectorName}`);
    const selectedSource = SOURCES.find((candidate) => candidate === source);
    if (selectedSource === undefined)
        throw new Error(`Unsupported source: ${source}`);
    const collector = await resolveCollector(modulePath, collectorName);
    const result = await sample({
        root,
        source: selectedSource,
        collector,
        warmup: options.has("warmup"),
        concurrency: positiveInteger(
            options.get("cpus") ?? String(runtime.availableCpus),
            "cpus",
        ),
        meters: {
            now: () => performance.now(),
            resourceUsage: () => process.resourceUsage(),
        },
    });
    if (result !== undefined) runtime.write(`${JSON.stringify(result)}\n`);
};

const runScenarios = async (input: {
    workloads: readonly (typeof WORKLOADS)[number][];
    sources: readonly BenchmarkSource[];
    selection: ReturnType<typeof selectRunOptions>;
    runtime: Runtime;
    environment: Record<string, string>;
}) => {
    const reports: ReturnType<typeof reportScenario>[] = [];
    for (const workload of input.workloads) {
        for (const source of input.sources) {
            const root = createRepository(
                workload,
                source,
                input.environment,
                input.runtime.tempRoot,
            );
            reports.push(
                await runWithCleanup(
                    () =>
                        reportScenario({
                            execPath: input.runtime.execPath,
                            scriptPath: input.runtime.scriptPath,
                            cwd: input.runtime.baseDirectory,
                            root,
                            workload,
                            source,
                            selection: input.selection,
                            environment: input.environment,
                        }),
                    () => rmSync(root, { recursive: true, force: true }),
                ),
            );
        }
    }
    return reports;
};

const run = async (options: Map<string, string>, runtime: Runtime) => {
    const selection = selectRunOptions(
        options,
        runtime.availableCpus,
        runtime.baseDirectory,
    );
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
    const gitIsolation = isolatedGitEnvironment(
        runtime.environment,
        runtime.tempRoot,
    );
    await runWithCleanup(async () => {
        const reports = await runScenarios({
            workloads,
            sources,
            selection,
            runtime,
            environment: gitIsolation.environment,
        });
        runtime.write(
            `${JSON.stringify(
                createReport(
                    selection,
                    reports,
                    gitIsolation.environment,
                    runtime,
                ),
                null,
                2,
            )}\n`,
        );
    }, gitIsolation.cleanup);
};

const main = async () => {
    const runtime: Runtime = {
        availableCpus: availableParallelism(),
        baseDirectory: process.cwd(),
        bunVersion: Bun.version,
        cwd: process.cwd(),
        environment: process.env,
        execPath: process.execPath,
        platform: process.platform,
        architecture: process.arch,
        scriptPath: resolve(Bun.main),
        tempRoot: tmpdir(),
        write: (text) => process.stdout.write(text),
    };
    const options = argumentsOf(Bun.argv.slice(2));
    if (options.has("help")) {
        runtime.write(help);
        return;
    }
    if (options.has("sample")) {
        await runSample(options, runtime);
        return;
    }
    await run(options, runtime);
};

if (import.meta.main) {
    try {
        await main();
    } catch (error) {
        process.stderr.write(`${failureMessage(error)}\n`);
        process.exitCode = 1;
    }
}
