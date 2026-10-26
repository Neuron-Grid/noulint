import type { ReviewInputCollectionOptions } from "@/src/adapters/source/options.ts";
import type { ReviewInput, ReviewSourceName } from "@/src/audit/input.ts";

export const RUNS = 5;
export const SOURCES = ["project", "working-tree", "staged"] as const;
export const WORKLOADS = [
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

export type Workload = (typeof WORKLOADS)[number];
export type Source = (typeof SOURCES)[number];
export type BenchmarkSource = Exclude<ReviewSourceName, "diff">;

export type Collector = (
    cwd: string,
    source: ReviewSourceName,
    options: ReviewInputCollectionOptions,
    concurrency: number,
) => ReviewInput | Promise<ReviewInput>;

export type BenchmarkSample = {
    wallMs: number;
    cpuMs: number;
    maxRssPlatformUnits: number;
    resultHash: string;
};

export type CollectorChoice = {
    name: "sync" | "async";
    modulePath: string;
};

export type ResourceUsage = ReturnType<typeof process.resourceUsage>;

/** The nondeterministic process/clock inputs a measurement needs. */
export type Meters = Readonly<{
    now: () => number;
    resourceUsage: () => ResourceUsage;
}>;

export type Writer = (text: string) => unknown;

export type RuntimeInfo = Readonly<{
    bunVersion: string;
    platform: string;
    architecture: string;
    cwd: string;
}>;

export type BenchmarkEnvironment = Readonly<Record<string, string>>;

export const fail = (message: string): never => {
    throw new Error(message);
};

export const failureMessage = (error: unknown) =>
    error instanceof Error ? error.message : String(error);
