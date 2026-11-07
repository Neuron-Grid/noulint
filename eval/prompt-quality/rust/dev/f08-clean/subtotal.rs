pub struct OrderLine {
    pub sku: String,
    pub quantity: u64,
    pub unit_cents: u64,
}

pub fn subtotal_cents(lines: &[OrderLine]) -> Option<u64> {
    let mut total: u64 = 0;
    for line in lines {
        total = total.checked_add(line.quantity.checked_mul(line.unit_cents)?)?;
    }
    Some(total)
}

pub fn format_subtotal(lines: &[OrderLine]) -> String {
    match subtotal_cents(lines) {
        Some(total) => format!("{total} cents across {} lines", lines.len()),
        None => "subtotal overflow".to_string(),
    }
}
