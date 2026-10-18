use std::env;

const DAY_SECONDS: u64 = 24 * 60 * 60;

pub struct Backup {
    pub name: String,
    pub created_at: u64,
    pub size_bytes: u64,
}

pub struct RetentionPolicy {
    pub keep_days: u64,
    pub keep_latest: usize,
}

pub fn backups_to_remove<'a>(backups: &'a [Backup], policy: &RetentionPolicy, now: u64) -> Vec<&'a str> {
    let mut newest_first: Vec<&Backup> = backups.iter().collect();
    newest_first.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    newest_first
        .into_iter()
        .skip(policy.keep_latest)
        .filter(|backup| now.saturating_sub(backup.created_at) > policy.keep_days.saturating_mul(DAY_SECONDS))
        .map(|backup| backup.name.as_str())
        .collect()
}

pub fn reclaimable_bytes(backups: &[Backup], policy: &RetentionPolicy, now: u64) -> u64 {
    let removed = backups_to_remove(backups, policy, now);
    backups
        .iter()
        .filter(|backup| removed.contains(&backup.name.as_str()))
        .map(|backup| backup.size_bytes)
        .sum()
}

fn whole_number(name: &str, fallback: u64) -> u64 {
    env::var(name).ok().and_then(|value| value.parse().ok()).unwrap_or(fallback)
}

pub fn read_retention_policy() -> RetentionPolicy {
    RetentionPolicy {
        keep_days: whole_number("BACKUP_KEEP_DAYS", 30),
        keep_latest: usize::try_from(whole_number("BACKUP_KEEP_LATEST", 3)).unwrap_or(usize::MAX),
    }
}
