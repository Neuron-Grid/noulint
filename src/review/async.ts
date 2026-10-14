/** The outcome of an operation that may fail: its value, or the error it raised. */
export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Runs an operation and returns its value or its thrown error as data. */
export const settle = async <T>(
    operation: () => T | Promise<T>,
): Promise<Settled<T>> => {
    try {
        return { ok: true, value: await operation() };
    } catch (error) {
        return { ok: false, error };
    }
};

/** Maps items in order, starting each operation only after the previous one completes. */
export const mapSequentially = async <T, R>(
    items: readonly T[],
    map: (item: T, index: number) => Promise<R>,
): Promise<readonly R[]> => {
    const results: R[] = [];
    for (const [index, item] of items.entries())
        results.push(await map(item, index));
    return results;
};
