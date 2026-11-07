use std::sync::{Mutex, PoisonError};

pub struct LineItem {
    pub sku: String,
    pub unit_cents: u64,
    pub quantity: u64,
}

struct Cart {
    coupons: Vec<String>,
    last_total_cents: u64,
}

static CART: Mutex<Cart> = Mutex::new(Cart { coupons: Vec::new(), last_total_cents: 0 });

fn coupon_percent(code: &str) -> Option<u64> {
    match code {
        "WELCOME10" => Some(10),
        "VIP20" => Some(20),
        _ => None,
    }
}

pub fn apply_coupon(code: &str) -> bool {
    if coupon_percent(code).is_none() {
        return false;
    }
    CART.lock().unwrap_or_else(PoisonError::into_inner).coupons.push(code.to_string());
    true
}

pub fn cart_total(items: &[LineItem]) -> u64 {
    let mut cart = CART.lock().unwrap_or_else(PoisonError::into_inner);
    let gross: u64 = items.iter().map(|item| item.unit_cents.saturating_mul(item.quantity)).sum();
    let percent: u64 = cart.coupons.iter().filter_map(|code| coupon_percent(code)).sum();
    cart.last_total_cents = gross.saturating_mul(100 - percent.min(50)) / 100;
    cart.last_total_cents
}

pub fn receipt_line() -> String {
    let cart = CART.lock().unwrap_or_else(PoisonError::into_inner);
    format!("Total: {} cents ({} coupons)", cart.last_total_cents, cart.coupons.len())
}

pub fn reset_cart() {
    let mut cart = CART.lock().unwrap_or_else(PoisonError::into_inner);
    cart.coupons.clear();
    cart.last_total_cents = 0;
}
