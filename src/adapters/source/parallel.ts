import { Worker } from "node:worker_threads";
import type { CollectionPass } from "@/src/adapters/source/collection-pass.ts";
import {
    type PreparedReviewableFiles,
    prepareReviewableFiles,
    readReviewableFiles,
    type SourceCollectionRequest,
} from "@/src/adapters/source/files.ts";
import { isGeneratedPath, isSensitivePath } from "@/src/audit/path-policy.ts";
import type { Settled } from "@/src/shared/async.ts";

export type SourceFileBatch = {
    request: SourceCollectionRequest;
    paths: readonly string[];
    pathStates: CollectionPass["pathStates"];
    configuration: CollectionPass["configuration"];
};

const MIN_PARALLEL_FILES = 1024;
const BATCH_FILES = 64;
const BATCH_BYTES = 4 * 1024 * 1024;

/** Uses measured workload bands; concurrency one keeps collection on the main thread. */
export const selectSourceConcurrency = (
    workload: { fileCount: number; totalBytes: bigint },
    availableCpus: number,
) => {
    if (!Number.isSafeInteger(availableCpus) || availableCpus < 1)
        throw new Error("Source CPU budget must be a positive safe integer.");
    const { fileCount, totalBytes } = workload;
    if (fileCount < MIN_PARALLEL_FILES || availableCpus === 1) return 1;
    const doublings = Math.max(
        0,
        Math.floor(Math.log2(fileCount / (MIN_PARALLEL_FILES * 2))),
    );
    const largeFiles = totalBytes >= BigInt(fileCount) * 64n * 1024n;
    return Math.min(availableCpus, largeFiles ? 4 : 4 + 2 * doublings);
};

const createSourceWorker = () =>
    new Worker(new URL("./file-worker.ts", import.meta.url), { env: {} });

/** One task at a time per worker; errors and premature exits always settle the pending task. */
const sourceWorker = (worker: Worker) => {
    let pending:
        | ((result: Settled<PreparedReviewableFiles>) => void)
        | undefined;
    let failure: Error | undefined;
    const fail = (error: Error) => {
        failure = error;
        pending?.({ ok: false, error });
        pending = undefined;
    };
    worker.on("error", fail);
    const exited = new Promise<void>((resolve) => {
        worker.once("exit", () => {
            fail(
                new Error("Source collection worker exited before completion."),
            );
            resolve();
        });
    });
    worker.on("message", (result: Settled<PreparedReviewableFiles>) => {
        pending?.(result);
        pending = undefined;
    });
    return {
        run: (batch: SourceFileBatch) =>
            new Promise<Settled<PreparedReviewableFiles>>((resolve) => {
                if (failure !== undefined)
                    return resolve({ ok: false, error: failure });
                pending = resolve;
                try {
                    worker.postMessage(batch);
                } catch (error) {
                    pending = undefined;
                    resolve({ ok: false, error });
                }
            }),
        close: async () => {
            if (failure === undefined) worker.postMessage(null);
            await exited;
        },
    };
};

/**
 * Runs a bounded number of file batches, draining in-flight tasks before closing
 * workers. Results and the first failure follow input order, never completion order.
 */
export const runSourceFileBatches = async (
    batches: readonly SourceFileBatch[],
    concurrency: number,
    createWorker: () => Worker = createSourceWorker,
) => {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1)
        throw new Error(
            "Source collection concurrency must be a positive safe integer.",
        );
    const workers: ReturnType<typeof sourceWorker>[] = [];
    const results: Settled<PreparedReviewableFiles>[] = [];
    let next = 0;
    let failed = false;
    const consume = async (worker: ReturnType<typeof sourceWorker>) => {
        while (!failed && next < batches.length) {
            const index = next++;
            const batch = batches[index];
            if (batch === undefined)
                throw new Error("Source file batch is missing.");
            const result = await worker.run(batch);
            results[index] = result;
            if (!result.ok) failed = true;
        }
    };
    try {
        for (let i = 0; i < Math.min(concurrency, batches.length); i += 1)
            workers.push(sourceWorker(createWorker()));
        await Promise.all(workers.map(consume));
        return results.map((result) => {
            if (!result.ok) throw result.error;
            return result.value;
        });
    } finally {
        await Promise.all(workers.map((worker) => worker.close()));
    }
};

/** Bounds retained buffers per task; a larger single file is always processed alone. */
const batchEnd = (
    paths: readonly string[],
    start: number,
    states: ReadonlyMap<string, CollectionPass["pathStates"][number]>,
) => {
    let end = start;
    let bytes = 0;
    while (end < paths.length && end - start < BATCH_FILES) {
        const path = paths[end];
        if (path === undefined) throw new Error("Source path is missing.");
        const identity = states.get(path)?.identity;
        const size =
            identity?.kind === "filesystem" ? Number(identity.size) : 0;
        if (end > start && bytes + size > BATCH_BYTES) break;
        bytes += size;
        end += 1;
    }
    return end;
};

const batchesFor = (
    request: SourceCollectionRequest,
    paths: readonly string[],
    pass: CollectionPass,
    stateByPath: ReadonlyMap<string, CollectionPass["pathStates"][number]>,
) => {
    const batches: SourceFileBatch[] = [];
    let start = 0;
    while (start < paths.length) {
        const end = batchEnd(paths, start, stateByPath);
        const selected = paths.slice(start, end);
        batches.push({
            request,
            paths: selected,
            pathStates: selected.flatMap((path) => {
                const state = stateByPath.get(path);
                return state === undefined ? [] : [state];
            }),
            configuration:
                pass.configuration?.configuration.source === "repository" &&
                selected.includes(pass.configuration.configuration.path)
                    ? pass.configuration
                    : undefined,
        });
        start = end;
    }
    return batches;
};

/** Parallelism is restricted to complete working-tree snapshots with enough work to amortize startup. */
export const readReviewableFilesParallel = async (
    request: SourceCollectionRequest,
    paths: readonly string[],
    pass: CollectionPass,
    availableCpus: number,
) => {
    const stateByPath = new Map(
        pass.pathStates.map((state) => [state.path, state]),
    );
    let fileCount = 0;
    let totalBytes = 0n;
    for (const path of paths) {
        if (isSensitivePath(path) || isGeneratedPath(path)) continue;
        const identity = stateByPath.get(path)?.identity;
        if (identity?.kind !== "filesystem" || identity.fileType !== "file")
            continue;
        fileCount += 1;
        totalBytes += BigInt(identity.size);
    }
    const concurrency = selectSourceConcurrency(
        { fileCount, totalBytes },
        availableCpus,
    );
    if (concurrency < 2)
        return prepareReviewableFiles(
            readReviewableFiles(request, paths, pass),
            request,
        );
    const results = await runSourceFileBatches(
        batchesFor(request, paths, pass, stateByPath),
        concurrency,
    );
    return {
        files: results.flatMap((result) => result.files),
        exclusions: results.flatMap((result) => result.exclusions),
        skippedSensitive: results.flatMap((result) => result.skippedSensitive),
        skippedGenerated: results.flatMap((result) => result.skippedGenerated),
        skippedUnsupported: results.flatMap(
            (result) => result.skippedUnsupported,
        ),
        sourceContext: results.flatMap((result) => result.sourceContext),
    };
};
