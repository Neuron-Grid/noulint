pub struct Line {
    pub sku: String,
    pub category: String,
    pub cents: u64,
    pub quantity: u64,
}

pub struct Customer {
    pub loyalty_years: u32,
}

pub fn checkout_total(lines: &[Line], customer: &Customer, month: u32) -> u64 {
    let mut total: u64 = lines.iter().map(|line| line.cents.saturating_mul(line.quantity)).sum();

    let books: Vec<&Line> = lines.iter().filter(|line| line.category == "books").collect();
    let book_units: u64 = books.iter().map(|line| line.quantity).sum();
    if book_units >= 3 {
        let cheapest = books.iter().map(|line| line.cents).min().unwrap_or(0);
        total = total.saturating_sub(cheapest.saturating_mul(book_units / 3));
    }

    if month == 12 {
        total = total.saturating_mul(9) / 10;
    }

    if customer.loyalty_years >= 5 {
        total = total.saturating_sub(500);
    } else if customer.loyalty_years >= 2 {
        total = total.saturating_sub(200);
    }

    total
}
