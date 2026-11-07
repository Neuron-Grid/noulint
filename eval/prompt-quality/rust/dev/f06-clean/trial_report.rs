use std::time::{SystemTime, UNIX_EPOCH};

const DAY_SECONDS: u64 = 24 * 60 * 60;

pub struct Account {
    pub id: String,
    pub trial_started_at: u64,
    pub trial_days: u64,
}

pub fn days_left(account: &Account, now: u64) -> u64 {
    account.trial_days.saturating_sub(now.saturating_sub(account.trial_started_at) / DAY_SECONDS)
}

pub fn expiring_soon(accounts: &[Account], now: u64) -> Vec<&str> {
    accounts
        .iter()
        .filter(|account| (1..=3).contains(&days_left(account, now)))
        .map(|account| account.id.as_str())
        .collect()
}

pub fn run(accounts: &[Account]) {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    for id in expiring_soon(accounts, now) {
        println!("{id}");
    }
}
