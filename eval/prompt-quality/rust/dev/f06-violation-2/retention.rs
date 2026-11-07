use std::env;

const DAY_SECONDS: u64 = 24 * 60 * 60;

pub struct Backup {
    pub name: String,
    pub created_at: u64,
    pub size_bytes: u64,
}

fn whole_number(text: Option<String>, fallback: u64) -> u64 {
    text.and_then(|value| value.parse().ok()).unwrap_or(fallback)
}

pub fn backups_to_remove(backups: &[Backup], now: u64) -> Vec<&str> {
    let keep_days = whole_number(env::var("BACKUP_KEEP_DAYS").ok(), 30);
    let keep_latest = whole_number(env::var("BACKUP_KEEP_LATEST").ok(), 3);
    let mut newest_first: Vec<&Backup> = backups.iter().collect();
    newest_first.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    newest_first
        .into_iter()
        .skip(usize::try_from(keep_latest).unwrap_or(usize::MAX))
        .filter(|backup| now.saturating_sub(backup.created_at) > keep_days.saturating_mul(DAY_SECONDS))
        .map(|backup| backup.name.as_str())
        .collect()
}

pub fn reclaimable_bytes(backups: &[Backup], now: u64) -> u64 {
    let removed = backups_to_remove(backups, now);
    backups
        .iter()
        .filter(|backup| removed.contains(&backup.name.as_str()))
        .map(|backup| backup.size_bytes)
        .sum()
}
