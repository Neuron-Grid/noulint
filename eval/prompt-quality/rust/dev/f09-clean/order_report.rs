use std::collections::HashMap;

pub struct Order {
    pub customer: String,
    pub amount: f64,
    pub currency: String,
}

pub fn parse_order(line: &str) -> Option<Order> {
    let fields: Vec<&str> = line.trim().split(',').collect();
    let [customer, amount, currency] = fields[..] else {
        return None;
    };
    let amount: f64 = amount.parse().ok().filter(|value: &f64| *value >= 0.0)?;
    (!customer.is_empty()).then(|| Order {
        customer: customer.to_string(),
        amount,
        currency: currency.to_string(),
    })
}

pub fn to_eur(order: &Order, eur_per_usd: f64) -> f64 {
    if order.currency == "USD" { order.amount * eur_per_usd } else { order.amount }
}

pub fn totals_by_customer(orders: &[Order], eur_per_usd: f64) -> Vec<(String, f64)> {
    let mut totals: HashMap<&str, f64> = HashMap::new();
    for order in orders {
        *totals.entry(order.customer.as_str()).or_default() += to_eur(order, eur_per_usd);
    }
    let mut ranked: Vec<(String, f64)> = totals.into_iter().map(|(c, t)| (c.to_string(), t)).collect();
    ranked.sort_by(|left, right| right.1.total_cmp(&left.1));
    ranked
}

pub fn render_totals(totals: &[(String, f64)]) -> String {
    std::iter::once("customer,total_eur".to_string())
        .chain(totals.iter().map(|(name, total)| format!("{name},{total:.2}")))
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn order_report(csv: &str, eur_per_usd: f64) -> String {
    let orders: Vec<Order> = csv.lines().filter_map(parse_order).collect();
    render_totals(&totals_by_customer(&orders, eur_per_usd))
}
