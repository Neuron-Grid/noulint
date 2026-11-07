use std::collections::HashMap;

#[derive(Debug, PartialEq)]
pub enum LedgerError {
    NonPositiveAmount,
    Overflow,
}

pub trait Ledger {
    /// Debits `amount_cents`. The amount must be positive; zero or negative
    /// amounts are rejected with `LedgerError::NonPositiveAmount`.
    fn debit(&mut self, account_id: &str, amount_cents: i64) -> Result<(), LedgerError>;
    fn balance(&self, account_id: &str) -> i64;
}

#[derive(Default)]
pub struct InMemoryLedger {
    balances: HashMap<String, i64>,
}

impl Ledger for InMemoryLedger {
    fn debit(&mut self, account_id: &str, amount_cents: i64) -> Result<(), LedgerError> {
        if amount_cents <= 0 {
            return Err(LedgerError::NonPositiveAmount);
        }
        let next = self.balance(account_id).checked_sub(amount_cents).ok_or(LedgerError::Overflow)?;
        self.balances.insert(account_id.to_string(), next);
        Ok(())
    }

    fn balance(&self, account_id: &str) -> i64 {
        self.balances.get(account_id).copied().unwrap_or(0)
    }
}

pub fn charge_fee(ledger: &mut dyn Ledger, account_id: &str) -> Result<(), LedgerError> {
    ledger.debit(account_id, 250)
}
