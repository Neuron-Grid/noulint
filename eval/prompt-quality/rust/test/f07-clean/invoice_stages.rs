pub struct Item {
    pub cents: u64,
    pub quantity: u64,
}

pub struct Priced {
    pub subtotal: f64,
}

pub struct Discounted {
    pub subtotal: f64,
    pub discount: f64,
}

pub struct Invoice {
    pub subtotal: f64,
    pub discount: f64,
    pub tax: f64,
    pub total: f64,
}

pub fn price(items: &[Item]) -> Priced {
    let cents: u64 = items.iter().map(|item| item.cents.saturating_mul(item.quantity)).sum();
    Priced { subtotal: cents as f64 }
}

pub fn apply_coupon(priced: Priced, coupon: Option<&str>) -> Discounted {
    let discount = if coupon == Some("SPRING") { priced.subtotal * 0.1 } else { 0.0 };
    Discounted { subtotal: priced.subtotal, discount }
}

pub fn add_tax(discounted: Discounted, tax_rate: f64) -> Invoice {
    let base = discounted.subtotal - discounted.discount;
    let tax = base * tax_rate;
    Invoice { subtotal: discounted.subtotal, discount: discounted.discount, tax, total: base + tax }
}

pub fn checkout(items: &[Item], coupon: Option<&str>, tax_rate: f64) -> Invoice {
    add_tax(apply_coupon(price(items), coupon), tax_rate)
}
