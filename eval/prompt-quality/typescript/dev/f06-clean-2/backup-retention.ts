export type Backup = { name: string; createdAtMs: number; sizeBytes: number };

export type RetentionPolicy = { keepDays: number; keepLatest: number };

const DAY_MS = 24 * 60 * 60 * 1000;

export const backupsToRemove = (
    backups: readonly Backup[],
    policy: RetentionPolicy,
    nowMs: number,
): string[] =>
    [...backups]
        .sort((left, right) => right.createdAtMs - left.createdAtMs)
        .slice(policy.keepLatest)
        .filter(
            (backup) => nowMs - backup.createdAtMs > policy.keepDays * DAY_MS,
        )
        .map((backup) => backup.name);

export const reclaimableBytes = (
    backups: readonly Backup[],
    policy: RetentionPolicy,
    nowMs: number,
): number => {
    const removed = new Set(backupsToRemove(backups, policy, nowMs));
    return backups
        .filter((backup) => removed.has(backup.name))
        .reduce((total, backup) => total + backup.sizeBytes, 0);
};

const wholeNumber = (text: string | undefined, fallback: number): number => {
    const value = Number.parseInt(text ?? "", 10);
    return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
};

export const readRetentionPolicy = (): RetentionPolicy => ({
    keepDays: wholeNumber(process.env["BACKUP_KEEP_DAYS"], 30),
    keepLatest: wholeNumber(process.env["BACKUP_KEEP_LATEST"], 3),
});
