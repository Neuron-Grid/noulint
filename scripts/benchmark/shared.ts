import { failureMessage } from "@/scripts/benchmark/model.ts";
import { settle } from "@/src/shared/async.ts";

export const runWithCleanup = async <T>(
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

export const median = (values: number[]) => {
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
        ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
        : (sorted[middle] ?? 0);
};
