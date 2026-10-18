import { availableParallelism } from "node:os";

export type Job = { id: string; weight: number };

type Slot = { load: number; jobs: Job[] };

export const planBatches = (jobs: readonly Job[], workers: number): Job[][] => {
    const slots = Array.from(
        { length: Math.max(1, Math.floor(workers)) },
        (): Slot => ({ load: 0, jobs: [] }),
    );
    for (const job of [...jobs].sort((a, b) => b.weight - a.weight)) {
        const lightest = slots.reduce((best, slot) =>
            slot.load < best.load ? slot : best,
        );
        lightest.load += job.weight;
        lightest.jobs.push(job);
    }
    return slots.map((slot) => slot.jobs).filter((batch) => batch.length > 0);
};

export const heaviestBatchWeight = (
    jobs: readonly Job[],
    workers: number,
): number =>
    Math.max(
        0,
        ...planBatches(jobs, workers).map((batch) =>
            batch.reduce((sum, job) => sum + job.weight, 0),
        ),
    );

export const hostWorkerCount = (): number => {
    const requested = Number.parseInt(process.env["WORKER_COUNT"] ?? "", 10);
    return Number.isSafeInteger(requested) && requested > 0
        ? requested
        : availableParallelism();
};
