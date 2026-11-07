use std::env;

pub struct CartLine {
    pub sku: String,
    pub cents: u64,
    pub quantity: u64,
}

fn gross(lines: &[CartLine]) -> u64 {
    lines.iter().map(|line| line.cents.saturating_mul(line.quantity)).sum()
}

pub fn final_price_cents(lines: &[CartLine]) -> u64 {
    let promo_percent: u64 = env::var("PROMO_PERCENT").ok().and_then(|v| v.parse().ok()).unwrap_or(0).min(100);
    let scaled = gross(lines).saturating_mul(100 - promo_percent);
    if env::var("ROUNDING").as_deref() == Ok("down") {
        scaled / 100
    } else {
        scaled.saturating_add(50) / 100
    }
}

pub fn savings_cents(lines: &[CartLine]) -> u64 {
    gross(lines).saturating_sub(final_price_cents(lines))
}
