import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { selectRunOptions } from "@/scripts/benchmark-source-collection.ts";

const projectRoot = resolve(import.meta.dir, "..");
const benchmarkPath = join(
    projectRoot,
    "scripts",
    "benchmark-source-collection.ts",
);

test("benchmark normalization uses supplied arguments and environment", () => {
    const result = Bun.spawnSync(
        [
            process.execPath,
            "--no-env-file",
            "-e",
            `import { argumentsOf, cleanEnvironment } from ${JSON.stringify(pathToFileURL(benchmarkPath).href)};
Bun.argv.splice(0, Bun.argv.length, "bun", "probe.ts", "--runs", "9");
const args = ["--runs", "2", "--collector", "sync"];
const environment = { KEEP: "configured", GIT_DIR: "discarded", gIt_CONFIG_GLOBAL: "discarded" };
const read = () => ({ args: [...argumentsOf(args)], environment: cleanEnvironment(environment) });
const before = read();
Bun.argv[3] = "7";
process.env.KEEP = "changed";
process.env.EXTRA = "changed";
console.log(JSON.stringify({ before, after: read() }));`,
        ],
        {
            cwd: projectRoot,
            env: { KEEP: "ambient" },
            stdout: "pipe",
            stderr: "pipe",
            timeout: 10_000,
        },
    );
    expect(result.exitCode).toBe(0);
    const normalized: Record<
        "before" | "after",
        { args: string[][]; environment: Record<string, string> }
    > = JSON.parse(result.stdout.toString("utf8"));
    expect(normalized.before).toEqual({
        args: [
            ["runs", "2"],
            ["collector", "sync"],
        ],
        environment: { KEEP: "configured" },
    });
    expect(normalized.after).toEqual(normalized.before);
});

test("benchmark selection rejects a relative base instead of reading ambient cwd", () => {
    expect(() => selectRunOptions(new Map(), 3, "relative")).toThrow(
        "Benchmark base directory must be absolute.",
    );
});

test("benchmark module selection uses the supplied base directory across cwd changes", () => {
    const scratch = mkdtempSync(join(tmpdir(), "noulint-benchmark-selection-"));
    try {
        const base = join(scratch, "configured");
        const result = Bun.spawnSync(
            [
                process.execPath,
                "--no-env-file",
                "-e",
                `import { selectRunOptions } from ${JSON.stringify(pathToFileURL(benchmarkPath).href)};
const options = new Map([
    ["collector-module", "collectors/current.ts"],
    ["baseline-module", "collectors/baseline.ts"],
]);
const before = selectRunOptions(options, 3, ${JSON.stringify(base)});
process.chdir(${JSON.stringify(scratch)});
const after = selectRunOptions(options, 3, ${JSON.stringify(base)});
const defaults = selectRunOptions(new Map(), 3, ${JSON.stringify(base)});
console.log(JSON.stringify({ before, after, defaults }));`,
            ],
            { cwd: projectRoot, stdout: "pipe", stderr: "pipe" },
        );
        expect(result.exitCode).toBe(0);
        const selected: {
            before: ReturnType<typeof selectRunOptions>;
            after: ReturnType<typeof selectRunOptions>;
            defaults: ReturnType<typeof selectRunOptions>;
        } = JSON.parse(result.stdout.toString("utf8"));
        expect(selected.before).toEqual(selected.after);
        expect(selected.before).toMatchObject({
            modulePath: join(base, "collectors/current.ts"),
            baselineModule: join(base, "collectors/baseline.ts"),
            cpus: 3,
        });
        expect(selected.defaults.modulePath).toBe(
            join(base, "src/review/source.ts"),
        );
        expect(selected.defaults.baselineModule).toBe(
            selected.defaults.modulePath,
        );
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

const installSyntheticHook = (
    userXdg: string,
    userGitConfig: string,
    hooksPath: string,
) => {
    mkdirSync(join(userXdg, "git"), { recursive: true });
    mkdirSync(hooksPath);
    const environment = Object.fromEntries(
        Object.entries(process.env).filter(
            ([name]) => !name.toUpperCase().startsWith("GIT_"),
        ),
    );
    environment["XDG_CONFIG_HOME"] = userXdg;
    execFileSync(
        "git",
        ["config", "--file", userGitConfig, "core.hooksPath", hooksPath],
        { cwd: projectRoot, env: environment, stdio: "pipe" },
    );
};

const collectorProbeSource = (
    sourceModule: string,
    expectedHome: string | null,
    expectedUserProfile: string | null,
) => `import { collectReviewInput as collect } from ${JSON.stringify(sourceModule)};
import { appendFileSync } from "node:fs";
const allowedGitEnvironment = new Set([
    "GIT_ATTR_NOSYSTEM",
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_NOSYSTEM",
]);
if (Object.keys(process.env).some((name) => {
    const upper = name.toUpperCase();
    return upper.startsWith("GIT_") && !allowedGitEnvironment.has(upper);
})) throw new Error("Unexpected Git override in benchmark collector child.");
if (process.env["GIT_CONFIG_GLOBAL"] === process.env["NOULINT_BENCHMARK_USER_CONFIG"])
    throw new Error("Benchmark collector child inherited the synthetic user config.");
if (process.env["XDG_CONFIG_HOME"] === process.env["NOULINT_BENCHMARK_USER_XDG"])
    throw new Error("Benchmark collector child inherited the synthetic user XDG directory.");
if (process.env["GIT_CONFIG_NOSYSTEM"] !== "1" || process.env["GIT_ATTR_NOSYSTEM"] !== "1")
    throw new Error("Benchmark collector child lacks Git system-config isolation.");
if ((process.env["HOME"] ?? null) !== ${JSON.stringify(expectedHome)} ||
    (process.env["USERPROFILE"] ?? null) !== ${JSON.stringify(expectedUserProfile)})
    throw new Error("Benchmark collector child changed the home environment.");
export const collectReviewInput = (...args: Parameters<typeof collect>) => {
    appendFileSync(
        process.env["NOULINT_BENCHMARK_OBSERVED_CONFIGS"] ?? "",
        (process.env["GIT_CONFIG_GLOBAL"] ?? "") + "\\n",
    );
    if (process.env["NOULINT_BENCHMARK_FAIL_AFTER_PROBE"] === "1")
        throw new Error("intentional benchmark collector failure");
    return collect(...args);
};
`;

const runBenchmark = (input: {
    collectorPath: string;
    userXdg: string;
    userGitConfig: string;
    sentinelPath: string;
    scratch: string;
    observedConfigPaths: string;
    failAfterProbe: boolean;
    cleanupPreload?: string;
}) =>
    Bun.spawnSync(
        [
            process.execPath,
            "--no-env-file",
            ...(input.cleanupPreload === undefined
                ? []
                : ["--preload", input.cleanupPreload]),
            benchmarkPath,
            "--collector",
            "sync",
            "--collector-module",
            input.collectorPath,
            "--source",
            "project",
            "--workload",
            "small-1",
            "--runs",
            "1",
        ],
        {
            cwd: projectRoot,
            env: {
                ...Object.fromEntries(
                    Object.entries(process.env).filter(
                        ([name]) =>
                            !name
                                .toUpperCase()
                                .startsWith("NOULINT_BENCHMARK_"),
                    ),
                ),
                XDG_CONFIG_HOME: input.userXdg,
                NOULINT_BENCHMARK_HOOK_SENTINEL: input.sentinelPath,
                NOULINT_BENCHMARK_USER_CONFIG: input.userGitConfig,
                NOULINT_BENCHMARK_USER_XDG: input.userXdg,
                NOULINT_BENCHMARK_OBSERVED_CONFIGS: input.observedConfigPaths,
                ...(input.failAfterProbe
                    ? { NOULINT_BENCHMARK_FAIL_AFTER_PROBE: "1" }
                    : {}),
                gIt_DiR: join(input.scratch, "unexpected-git-dir"),
            },
            stdout: "pipe",
            stderr: "pipe",
            timeout: 30_000,
        },
    );

const scratchFixture = (scratch: string) => {
    const userXdg = join(scratch, "user-xdg");
    const userGitConfig = join(userXdg, "git", "config");
    const hooksPath = join(scratch, "user-hooks");
    const sentinelPath = join(scratch, "hook-ran");
    const collectorPath = join(scratch, "collector-probe.ts");
    const observedConfigPaths = join(scratch, "observed-config-paths.txt");

    installSyntheticHook(userXdg, userGitConfig, hooksPath);
    writeFileSync(
        join(hooksPath, "pre-commit"),
        '#!/bin/sh\n: > "$NOULINT_BENCHMARK_HOOK_SENTINEL"\n',
        { mode: 0o700 },
    );
    const sourceModule = pathToFileURL(
        join(projectRoot, "src", "review", "source.ts"),
    ).href;
    writeFileSync(
        collectorPath,
        collectorProbeSource(
            sourceModule,
            process.env["HOME"] ?? null,
            process.env["USERPROFILE"] ?? null,
        ),
    );
    return {
        collectorPath,
        observedConfigPaths,
        sentinelPath,
        userGitConfig,
        userXdg,
    };
};

test.each([
    { outcome: "successful run", failAfterProbe: false },
    { outcome: "collector failure", failAfterProbe: true },
])("cleans isolated Git settings after a $outcome", (scenario) => {
    const scratch = mkdtempSync(
        join(tmpdir(), "noulint-source-benchmark-isolation-test-"),
    );
    try {
        const fixture = scratchFixture(scratch);
        const result = runBenchmark({
            ...fixture,
            scratch,
            failAfterProbe: scenario.failAfterProbe,
        });
        const observedConfigPaths = readFileSync(
            fixture.observedConfigPaths,
            "utf8",
        )
            .trim()
            .split("\n");

        expect(existsSync(fixture.sentinelPath)).toBe(false);
        expect(observedConfigPaths.length).toBeGreaterThan(0);
        expect(
            observedConfigPaths.every(
                (configPath) => !existsSync(resolve(configPath, "..")),
            ),
        ).toBe(true);
        if (scenario.failAfterProbe) {
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr.toString("utf8")).toContain(
                "intentional benchmark collector failure",
            );
        } else {
            expect(result.exitCode).toBe(0);
            expect(result.stderr.toString("utf8")).toBe("");
            const report: { scenarios: { resultsMatch: boolean }[] } =
                JSON.parse(result.stdout.toString("utf8"));
            expect(report.scenarios).toHaveLength(1);
            expect(report.scenarios[0]?.resultsMatch).toBe(true);
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
});

const failingCleanupPreload = (
    scratch: string,
    cleanup: "repository" | "isolation" | "both",
) => {
    const preload = join(scratch, "cleanup-preload.ts");
    const observed = join(scratch, "cleanup-observed.jsonl");
    writeFileSync(
        preload,
        `import { mock } from "bun:test";
import * as fs from "node:fs";
import { basename } from "node:path";
const original = { ...fs };
mock.module("node:fs", () => ({
    ...original,
    rmSync: (...args: Parameters<typeof fs.rmSync>) => {
        original.rmSync(...args);
        const path = String(args[0]);
        const name = basename(path);
        const kind = name.startsWith("noulint-source-bench-git-") ? "isolation" :
            name.startsWith("noulint-source-bench-") ? "repository" : undefined;
        const cleanup = ${JSON.stringify(cleanup)};
        if (kind !== undefined && (cleanup === "both" || cleanup === kind)) {
            original.appendFileSync(${JSON.stringify(observed)}, JSON.stringify({ kind, path }) + "\\n");
            throw new Error("intentional " + kind + " cleanup failure");
        }
    },
}));
`,
    );
    return { preload, observed };
};

test.each(
    (["repository", "isolation", "both"] as const).flatMap((cleanup) =>
        [false, true].map((failAfterProbe) => ({ cleanup, failAfterProbe })),
    ),
)(
    "retains failures when cleanup=$cleanup and collectorFailure=$failAfterProbe",
    (scenario) => {
        const scratch = mkdtempSync(
            join(tmpdir(), "noulint-benchmark-cleanup-test-"),
        );
        try {
            const fixture = scratchFixture(scratch);
            const cleanup = failingCleanupPreload(scratch, scenario.cleanup);
            const result = runBenchmark({
                ...fixture,
                scratch,
                failAfterProbe: scenario.failAfterProbe,
                cleanupPreload: cleanup.preload,
            });
            const stderr = result.stderr.toString("utf8");
            expect(result.exitCode).not.toBe(0);
            if (scenario.failAfterProbe)
                expect(stderr).toContain(
                    "intentional benchmark collector failure",
                );
            const expected =
                scenario.cleanup === "both"
                    ? ["repository", "isolation"]
                    : [scenario.cleanup];
            for (const kind of expected)
                expect(stderr).toContain(`intentional ${kind} cleanup failure`);
            const observed: { kind: string; path: string }[] = readFileSync(
                cleanup.observed,
                "utf8",
            )
                .trim()
                .split("\n")
                .map((line) => JSON.parse(line));
            expect(observed.map(({ kind }) => kind)).toEqual(expected);
            expect(observed.every(({ path }) => !existsSync(path))).toBe(true);
        } finally {
            rmSync(scratch, { recursive: true, force: true });
        }
    },
);
