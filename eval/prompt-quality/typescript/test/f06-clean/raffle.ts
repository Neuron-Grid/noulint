export type Entry = { name: string; tickets: number };

export const drawWinners = (
    entries: readonly Entry[],
    count: number,
    random: () => number,
): string[] => {
    const pool = entries.flatMap((entry) =>
        Array.from({ length: entry.tickets }, () => entry.name),
    );
    const winners: string[] = [];
    while (winners.length < count && pool.length > 0) {
        const [name] = pool.splice(Math.floor(random() * pool.length), 1);
        if (name !== undefined && !winners.includes(name)) winners.push(name);
    }
    return winners;
};

export const seededRandom = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 2 ** 32;
    };
};
