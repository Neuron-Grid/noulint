use std::collections::HashMap;

pub fn order_report(csv: &str, eur_per_usd: f64) -> String {
    let mut totals: HashMap<String, f64> = HashMap::new();
    let mut rejected = 0;
    for raw in csv.lines() {
        let fields: Vec<&str> = raw.trim().split(',').collect();
        let [customer, amount_text, currency] = fields[..] else {
            rejected += 1;
            continue;
        };
        let amount: f64 = match amount_text.parse() {
            Ok(value) if value >= 0.0 && !customer.is_empty() => value,
            _ => {
                rejected += 1;
                continue;
            }
        };
        let eur = if currency == "USD" { amount * eur_per_usd } else { amount };
        *totals.entry(customer.to_string()).or_default() += eur;
    }
    let mut ranked: Vec<(String, f64)> = totals.into_iter().collect();
    ranked.sort_by(|left, right| right.1.total_cmp(&left.1));
    let mut lines = vec!["customer,total_eur".to_string()];
    for (customer, total) in ranked {
        lines.push(format!("{customer},{total:.2}"));
    }
    lines.push(format!("rejected,{rejected}"));
    lines.join("\n")
}
