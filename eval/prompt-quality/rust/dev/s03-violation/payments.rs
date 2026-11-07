use std::collections::HashMap;

pub fn fee(method: &str, amount_cents: u64) -> Option<u64> {
    match method {
        "card" => Some(amount_cents.saturating_mul(29) / 1000 + 30),
        "paypal" => Some(amount_cents.saturating_mul(34) / 1000 + 35),
        "bank_transfer" => Some(50),
        "crypto" => Some(amount_cents / 100),
        _ => None,
    }
}

pub fn validate(method: &str, details: &HashMap<String, String>) -> bool {
    let field = |name: &str| details.get(name).map_or("", String::as_str);
    match method {
        "card" => field("number").len() == 16 && field("number").bytes().all(|b| b.is_ascii_digit()),
        "paypal" => field("email").contains('@'),
        "bank_transfer" => field("iban").len() >= 15,
        "crypto" => field("wallet").starts_with("0x"),
        _ => false,
    }
}

pub fn label(method: &str) -> &'static str {
    match method {
        "card" => "Credit card",
        "paypal" => "PayPal",
        "bank_transfer" => "Bank transfer",
        "crypto" => "Crypto wallet",
        _ => "Unknown",
    }
}
