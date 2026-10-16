use std::collections::BTreeMap;

#[derive(Clone, PartialEq)]
pub struct Entry {
    pub account_id: String,
    pub amount_cents: i64,
    pub date: String,
    pub paid: bool,
}

pub struct MonthClose {
    pub kept: Vec<Entry>,
    pub archived: Vec<Entry>,
    pub statements: Vec<String>,
    pub tax_report: String,
}

pub fn close_month(entries: Vec<Entry>, month: &str, annual_rate_basis_points: i64) -> MonthClose {
    let mut balances: BTreeMap<&str, i64> = BTreeMap::new();
    for entry in &entries {
        *balances.entry(entry.account_id.as_str()).or_default() += entry.amount_cents;
    }
    let mut statements = Vec::new();
    let mut interest_total = 0;
    for (account_id, balance) in &balances {
        let interest = if *balance > 0 { balance * annual_rate_basis_points / 120_000 } else { 0 };
        let late_fee = if entries.iter().any(|e| e.account_id == *account_id && !e.paid) { 1500 } else { 0 };
        interest_total += interest;
        statements.push(format!(
            "Statement {month} for {account_id}\nBalance: {balance}\nInterest: {interest}\nLate fee: {late_fee}"
        ));
    }
    let cutoff = format!("{month}-01");
    let (archived, kept): (Vec<Entry>, Vec<Entry>) =
        entries.into_iter().partition(|entry| entry.paid && entry.date < cutoff);
    let tax_report = format!("month={month};interest_paid={interest_total};withholding={}", interest_total / 4);
    MonthClose { kept, archived, statements, tax_report }
}
