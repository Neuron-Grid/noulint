import { expect, test } from "bun:test";
import { MessageChannel, type MessagePort, Worker } from "node:worker_threads";
import type { SourceFileBatch } from "@/src/adapters/source/parallel.ts";
import {
    runSourceFileBatches,
    selectSourceConcurrency,
} from "@/src/adapters/source/parallel.ts";

test.each([
    { files: 0, bytes: 0n, cpus: 10, workers: 1 },
    { files: 32, bytes: 33554432n, cpus: 10, workers: 1 },
    { files: 1023, bytes: 65472n, cpus: 10, workers: 1 },
    { files: 1024, bytes: 65536n, cpus: 1, workers: 1 },
    { files: 1024, bytes: 65536n, cpus: 2, workers: 2 },
    { files: 1024, bytes: 65536n, cpus: 10, workers: 4 },
    { files: 4095, bytes: 262080n, cpus: 10, workers: 4 },
    { files: 4096, bytes: 262144n, cpus: 10, workers: 6 },
    { files: 4096, bytes: 262144n, cpus: 3, workers: 3 },
    { files: 8192, bytes: 524288n, cpus: 10, workers: 8 },
    { files: 16384, bytes: 1048576n, cpus: 10, workers: 10 },
    { files: 16384, bytes: 1048576n, cpus: 64, workers: 10 },
    { files: 4096, bytes: 268435455n, cpus: 10, workers: 6 },
    { files: 4096, bytes: 268435456n, cpus: 10, workers: 4 },
    { files: 8192, bytes: 9007199254740993n, cpus: 10, workers: 4 },
])(
    "selects concurrency $workers for $files files, $bytes bytes and $cpus CPUs",
    (scenario) => {
        expect(
            selectSourceConcurrency(
                { fileCount: scenario.files, totalBytes: scenario.bytes },
                scenario.cpus,
            ),
        ).toBe(scenario.workers);
    },
);

test("rejects an invalid CPU budget before starting workers", () => {
    expect(() =>
        selectSourceConcurrency({ fileCount: 4096, totalBytes: 262144n }, 0),
    ).toThrow("Source CPU budget must be a positive safe integer.");
});

type WorkerMessage = {
    type: "started" | "crashing" | "exiting" | "closed";
    workerId: number;
    id?: string;
};

const batch = (id: string): SourceFileBatch => ({
    request: { root: "/test", source: "project", options: {} },
    paths: [id],
    pathStates: [],
    configuration: undefined,
});

const createWorkerHarness = (
    options: { crashAt?: string; exitAt?: string } = {},
) => {
    const ports = new Map<number, MessagePort>();
    const workers: Worker[] = [];
    const operations: Promise<unknown>[] = [];
    const messages: WorkerMessage[] = [];
    const waiters: ((message: WorkerMessage) => void)[] = [];
    const createWorker = () => {
        const workerId = ports.size;
        const channel = new MessageChannel();
        ports.set(workerId, channel.port1);
        channel.port1.on("message", (message: WorkerMessage) => {
            const waiter = waiters.shift();
            if (waiter === undefined) messages.push(message);
            else waiter(message);
        });
        const worker = new Worker(
            new URL("./fixtures/source-worker.ts", import.meta.url),
            {
                workerData: { control: channel.port2, workerId, ...options },
                transferList: [channel.port2],
            },
        );
        workers.push(worker);
        return worker;
    };
    return {
        createWorker,
        run: (batches: readonly SourceFileBatch[], concurrency: number) => {
            const operation = runSourceFileBatches(
                batches,
                concurrency,
                createWorker,
            );
            operations.push(operation);
            void operation.catch(() => {});
            return operation;
        },
        cleanup: async () => {
            for (const port of ports.values()) port.close();
            await Promise.allSettled(
                workers.map((worker) => worker.terminate()),
            );
            await Promise.allSettled(operations);
        },
        workerCount: () => ports.size,
        putBack: (message: WorkerMessage) => messages.unshift(message),
        nextMessage: () =>
            new Promise<WorkerMessage>((resolve) => {
                const message = messages.shift();
                if (message === undefined) waiters.push(resolve);
                else resolve(message);
            }),
        release: (workerId: number, id: string) =>
            ports.get(workerId)?.postMessage({ type: "release", id }),
    };
};

const started = async (harness: ReturnType<typeof createWorkerHarness>) => {
    let message = await harness.nextMessage();
    const skipped: WorkerMessage[] = [];
    while (message.type !== "started") {
        skipped.push(message);
        message = await harness.nextMessage();
    }
    for (const skippedMessage of skipped.reverse())
        harness.putBack(skippedMessage);
    return message;
};

test("runs at the worker limit, reuses workers, and preserves input order", async () => {
    const harness = createWorkerHarness();
    try {
        const operation = harness.run(["a", "b", "c", "d", "e"].map(batch), 2);

        const first = await started(harness);
        const second = await started(harness);
        expect(new Set([first.id, second.id])).toEqual(new Set(["a", "b"]));
        expect(harness.workerCount()).toBe(2);

        const workerForB = first.id === "b" ? first.workerId : second.workerId;
        const workerForA = first.id === "a" ? first.workerId : second.workerId;
        harness.release(workerForB, "b");
        const third = await started(harness);
        expect(third.id).toBe("c");
        harness.release(third.workerId, "c");
        const fourth = await started(harness);
        expect(fourth.id).toBe("d");
        harness.release(fourth.workerId, "d");
        const fifth = await started(harness);
        expect(fifth.id).toBe("e");
        harness.release(fifth.workerId, "e");
        harness.release(workerForA, "a");

        expect(
            (await operation).map((result) => result.files[0]?.path),
        ).toEqual(["a", "b", "c", "d", "e"]);
        expect((await harness.nextMessage()).type).toBe("closed");
        expect((await harness.nextMessage()).type).toBe("closed");
    } finally {
        await harness.cleanup();
    }
});

test.each([
    {
        name: "six simultaneous workers",
        batchIds: ["a", "b", "c", "d", "e", "f"],
        expectedStarted: ["a", "b", "c", "d", "e", "f"],
        expectedPaths: ["a", "b", "c", "d", "e", "f"],
        concurrency: 6,
        expectedWorkers: 6,
    },
    {
        name: "ten simultaneous workers",
        batchIds: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"],
        expectedStarted: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"],
        expectedPaths: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"],
        concurrency: 10,
        expectedWorkers: 10,
    },
    {
        name: "worker count stays at task count",
        batchIds: ["a", "b"],
        expectedStarted: ["a", "b"],
        expectedPaths: ["a", "b"],
        concurrency: 10,
        expectedWorkers: 2,
    },
])(
    "starts $expectedWorkers workers for $name and keeps output ordered",
    async (scenario) => {
        const harness = createWorkerHarness();
        try {
            const operation = harness.run(
                scenario.batchIds.map(batch),
                scenario.concurrency,
            );
            const startedBatches: WorkerMessage[] = [];
            for (let index = 0; index < scenario.expectedWorkers; index += 1)
                startedBatches.push(await started(harness));

            expect(
                startedBatches
                    .map(({ id }) => id)
                    .sort((left, right) =>
                        (left ?? "").localeCompare(right ?? ""),
                    ),
            ).toEqual([...scenario.expectedStarted]);
            expect(harness.workerCount()).toBe(scenario.expectedWorkers);

            const workerByPath = new Map(
                startedBatches.flatMap((message) =>
                    message.id === undefined
                        ? []
                        : [[message.id, message.workerId] as const],
                ),
            );
            for (const id of [...scenario.batchIds].reverse()) {
                const workerId = workerByPath.get(id);
                if (workerId === undefined)
                    throw new Error(`No started worker for ${id}.`);
                harness.release(workerId, id);
            }

            expect(
                (await operation).map((result) => result.files[0]?.path),
            ).toEqual([...scenario.expectedPaths]);
            const closedWorkers: WorkerMessage[] = [];
            for (let index = 0; index < scenario.expectedWorkers; index += 1)
                closedWorkers.push(await harness.nextMessage());
            expect(closedWorkers.map(({ type }) => type)).toEqual(
                Array.from(
                    { length: scenario.expectedWorkers },
                    () => "closed",
                ),
            );
        } finally {
            await harness.cleanup();
        }
    },
);

test("settles worker errors, premature exits, and cleanup", async () => {
    const harness = createWorkerHarness();
    try {
        const operation = harness.run(
            ["error-a", "error-b", "never-started"].map(batch),
            2,
        );
        const first = await started(harness);
        const second = await started(harness);
        const workerForErrorB =
            first.id === "error-b" ? first.workerId : second.workerId;
        const workerForErrorA =
            first.id === "error-a" ? first.workerId : second.workerId;

        harness.release(workerForErrorB, "error-b");
        harness.release(workerForErrorA, "error-a");
        await expect(operation).rejects.toThrow("failed error-a");
        expect((await harness.nextMessage()).type).toBe("closed");
        expect((await harness.nextMessage()).type).toBe("closed");
    } finally {
        await harness.cleanup();
    }

    const crashHarness = createWorkerHarness({ crashAt: "crash-a" });
    try {
        const crashOperation = crashHarness.run(["crash-a", "b"].map(batch), 2);
        const crashFirst = await started(crashHarness);
        const crashSecond = await started(crashHarness);
        const crashed = crashFirst.id === "crash-a" ? crashFirst : crashSecond;
        const crashSurvivor =
            crashFirst.id === "crash-a" ? crashSecond : crashFirst;

        expect((await crashHarness.nextMessage()).type).toBe("crashing");
        crashHarness.release(crashSurvivor.workerId, "b");
        await expect(crashOperation).rejects.toThrow("worker crash: crash-a");
        expect((await crashHarness.nextMessage()).type).toBe("closed");
        expect(crashed.workerId).not.toBe(crashSurvivor.workerId);
    } finally {
        await crashHarness.cleanup();
    }

    const exitHarness = createWorkerHarness({ exitAt: "exit-a" });
    try {
        const exitOperation = exitHarness.run(["exit-a", "b"].map(batch), 2);
        const exitFirst = await started(exitHarness);
        const exitSecond = await started(exitHarness);
        const exiting = exitFirst.id === "exit-a" ? exitFirst : exitSecond;
        const exitSurvivor = exitFirst.id === "exit-a" ? exitSecond : exitFirst;

        expect((await exitHarness.nextMessage()).type).toBe("exiting");
        exitHarness.release(exitSurvivor.workerId, "b");
        await expect(exitOperation).rejects.toThrow(
            "Source collection worker exited before completion.",
        );
        expect((await exitHarness.nextMessage()).type).toBe("closed");
        expect(exiting.workerId).not.toBe(exitSurvivor.workerId);
    } finally {
        await exitHarness.cleanup();
    }
});
