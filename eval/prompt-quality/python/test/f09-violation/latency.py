def latency_table(log: str) -> str:
    buckets: dict[str, list[int]] = {}
    for line in log.splitlines():
        fields = line.split(" ")
        if len(fields) < 3 or fields[1] != "INFO":
            continue
        latency = next((f for f in fields[2:] if f.startswith("latency=")), None)
        if latency is None:
            continue
        hour = fields[0][:13]
        buckets.setdefault(hour, []).append(int(latency.removeprefix("latency=").removesuffix("ms")))
    rows = ["hour            count  p50   p95"]
    for hour in sorted(buckets):
        values = sorted(buckets[hour])
        p50 = values[int(len(values) * 0.5)]
        p95 = values[min(len(values) - 1, int(len(values) * 0.95))]
        rows.append(f"{hour:<16}{len(values):>5}{p50:>6}{p95:>6}")
    return "\n".join(rows)
