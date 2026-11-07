use std::time::{SystemTime, UNIX_EPOCH};

const DAY_SECONDS: u64 = 24 * 60 * 60;

pub struct Account {
    pub id: String,
    pub trial_started_at: u64,
    pub trial_days: u64,
}

pub struct TrialStatus {
    pub account_id: String,
    pub days_left: u64,
    pub expired: bool,
}

pub fn trial_status(account: &Account) -> TrialStatus {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let elapsed_days = now.saturating_sub(account.trial_started_at) / DAY_SECONDS;
    let days_left = account.trial_days.saturating_sub(elapsed_days);
    TrialStatus { account_id: account.id.clone(), days_left, expired: days_left == 0 }
}

pub fn accounts_to_notify(accounts: &[Account]) -> Vec<String> {
    accounts
        .iter()
        .map(trial_status)
        .filter(|status| (1..=3).contains(&status.days_left))
        .map(|status| status.account_id)
        .collect()
}
