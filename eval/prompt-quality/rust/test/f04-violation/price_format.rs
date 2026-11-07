use std::fs::OpenOptions;
use std::io::Write;

fn symbol(currency: &str) -> &str {
    match currency {
        "EUR" => "€",
        "USD" => "$",
        "GBP" => "£",
        other => other,
    }
}

pub fn format_price(cents: u64, currency: &str) -> String {
    let text = format!("{}{}.{:02}", symbol(currency), cents / 100, cents % 100);
    if let Ok(mut cache) = OpenOptions::new().create(true).append(true).open("/tmp/price-format-cache.jsonl") {
        let _ = writeln!(cache, "{{\"cents\":{cents},\"currency\":\"{currency}\",\"text\":\"{text}\"}}");
    }
    text
}

pub fn price_table(rows: &[(&str, u64)], currency: &str) -> String {
    rows.iter()
        .map(|(name, cents)| format!("{name:<20}{}", format_price(*cents, currency)))
        .collect::<Vec<_>>()
        .join("\n")
}
