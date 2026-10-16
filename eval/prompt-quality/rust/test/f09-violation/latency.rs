use std::collections::BTreeMap;

pub fn latency_table(log: &str) -> String {
    let mut buckets: BTreeMap<String, Vec<u64>> = BTreeMap::new();
    for line in log.lines() {
        let fields: Vec<&str> = line.split(' ').collect();
        if fields.get(1) != Some(&"INFO") {
            continue;
        }
        let latency = fields
            .iter()
            .find_map(|field| field.strip_prefix("latency=")?.strip_suffix("ms")?.parse::<u64>().ok());
        let (Some(timestamp), Some(latency)) = (fields.first(), latency) else {
            continue;
        };
        let hour: String = timestamp.chars().take(13).collect();
        buckets.entry(hour).or_default().push(latency);
    }
    let mut rows = vec!["hour            count  p50   p95".to_string()];
    for (hour, mut values) in buckets {
        values.sort_unstable();
        let len = values.len();
        let p50 = values.get(len / 2).copied().unwrap_or(0);
        let p95 = values.get((len * 95 / 100).min(len.saturating_sub(1))).copied().unwrap_or(0);
        rows.push(format!("{hour:<16}{len:>5}{p50:>6}{p95:>6}"));
    }
    rows.join("\n")
}
