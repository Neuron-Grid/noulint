export const latencyTable = (log: string): string => {
    const buckets = new Map<string, number[]>();
    for (const line of log.split("\n")) {
        const [timestamp = "", level = "", ...fields] = line.split(" ");
        const latency = fields
            .find((field) => field.startsWith("latency="))
            ?.slice("latency=".length, -"ms".length);
        if (level !== "INFO" || latency === undefined) continue;
        const hour = timestamp.slice(0, 13);
        const values = buckets.get(hour) ?? [];
        values.push(Number(latency));
        buckets.set(hour, values);
    }
    const rows: string[] = ["hour            count  p50   p95"];
    for (const [hour, values] of [...buckets].sort()) {
        const sorted = values.toSorted((left, right) => left - right);
        const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
        const p95 =
            sorted[
                Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))
            ] ?? 0;
        rows.push(
            `${hour.padEnd(16)}${String(values.length).padStart(5)}${String(p50).padStart(6)}${String(p95).padStart(6)}`,
        );
    }
    return rows.join("\n");
};
