use std::collections::HashMap;

pub type Context = HashMap<&'static str, f64>;

fn price_items(context: &mut Context) {
    let subtotal = context.get("unit_cents").copied().unwrap_or(0.0) * context.get("quantity").copied().unwrap_or(0.0);
    context.insert("subtotal", subtotal);
}

fn apply_coupon(context: &mut Context) {
    let has_coupon = context.get("spring_coupon").copied().unwrap_or(0.0) > 0.0;
    let subtotal = context.get("subtotal").copied().unwrap_or(0.0);
    context.insert("discount", if has_coupon { subtotal * 0.1 } else { 0.0 });
}

fn add_tax(context: &mut Context) {
    let base = context.get("subtotal").copied().unwrap_or(0.0) - context.get("discount").copied().unwrap_or(0.0);
    let tax = base * context.get("tax_rate").copied().unwrap_or(0.2);
    context.insert("tax", tax);
    context.insert("total", base + tax);
}

const STEPS: [fn(&mut Context); 3] = [price_items, apply_coupon, add_tax];

pub fn run_checkout(context: &mut Context) {
    for step in STEPS {
        step(context);
    }
}
