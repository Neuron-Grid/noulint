import { isAbsolute, resolve } from "node:path";

import { fail, RUNS, SOURCES, WORKLOADS } from "@/scripts/benchmark/model.ts";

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

export const positiveInteger = (value: string, name: string) => {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1)
        return fail(`--${name} must be a positive integer.`);
    return parsed;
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

export type RunSelection = ReturnType<typeof selectRunOptions>;
