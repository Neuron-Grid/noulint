import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
    type BenchmarkSample,
    type BenchmarkSource,
    type Collector,
    type CollectorChoice,
    fail,
    type Meters,
} from "@/scripts/benchmark/model.ts";
import type { ReviewInput } from "@/src/audit/input.ts";

export const resolveCollector = async (modulePath: string, name: string) => {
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

/** Measures one collection with the caller-supplied clock and process meters. */
export const sample = async (settings: {
    root: string;
    source: BenchmarkSource;
    collector: Collector;
    warmup: boolean;
    concurrency: number;
    meters: Meters;
}) => {
    const { root, source, collector, warmup, concurrency, meters } = settings;
    const collect = () =>
        collector(root, source, { completeContext: true }, concurrency);
    if (warmup) {
        await collect();
        return undefined;
    }
    const before = meters.resourceUsage();
    const started = meters.now();
    const input = await collect();
    const wallMs = meters.now() - started;
    const after = meters.resourceUsage();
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

/** Runs one collection in a fresh child process. */
export const measure = (settings: {
    execPath: string;
    scriptPath: string;
    cwd: string;
    root: string;
    source: BenchmarkSource;
    collector: "sync" | "async";
    modulePath: string;
    cpus: number;
    environment: Record<string, string>;
    warmup?: boolean;
}) => {
    const args = [
        settings.execPath,
        "--no-env-file",
        settings.scriptPath,
        "--sample",
        "--root",
        settings.root,
        "--source",
        settings.source,
        "--collector",
        settings.collector,
        "--collector-module",
        settings.modulePath,
        "--cpus",
        String(settings.cpus),
        ...(settings.warmup === true ? ["--warmup"] : []),
    ];
    const result = Bun.spawnSync(args, {
        cwd: settings.cwd,
        env: settings.environment,
        stdout: "pipe",
        stderr: "pipe",
    });
    if (result.exitCode !== 0)
        fail(`Benchmark child failed: ${result.stderr.toString("utf8")}`);
    return settings.warmup === true
        ? undefined
        : (JSON.parse(result.stdout.toString("utf8")) as BenchmarkSample);
};

export const runPair = (input: {
    collectors: CollectorChoice[];
    samples: Record<"sync" | "async", BenchmarkSample[]>;
    execPath: string;
    scriptPath: string;
    cwd: string;
    root: string;
    source: BenchmarkSource;
    run: number;
    cpus: number;
    environment: Record<string, string>;
}) => {
    const {
        collectors,
        samples,
        execPath,
        scriptPath,
        cwd,
        root,
        source,
        run,
        cpus,
        environment,
    } = input;
    const options = (collector: CollectorChoice, warmup: boolean) => ({
        execPath,
        scriptPath,
        cwd,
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
