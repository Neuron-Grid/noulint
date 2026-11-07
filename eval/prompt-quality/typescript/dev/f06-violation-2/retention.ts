export type Backup = { name: string; createdAtMs: number; sizeBytes: number };

const DAY_MS = 24 * 60 * 60 * 1000;

const wholeNumber = (text: string | undefined, fallback: number): number => {
    const value = Number.parseInt(text ?? "", 10);
    return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
};

export const backupsToRemove = (
    backups: readonly Backup[],
    nowMs: number,
): string[] => {
    const keepDays = wholeNumber(process.env["BACKUP_KEEP_DAYS"], 30);
    const keepLatest = wholeNumber(process.env["BACKUP_KEEP_LATEST"], 3);
    return [...backups]
        .sort((left, right) => right.createdAtMs - left.createdAtMs)
        .slice(keepLatest)
        .filter((backup) => nowMs - backup.createdAtMs > keepDays * DAY_MS)
        .map((backup) => backup.name);
};

export const reclaimableBytes = (
    backups: readonly Backup[],
    nowMs: number,
): number => {
    const removed = new Set(backupsToRemove(backups, nowMs));
    return backups
        .filter((backup) => removed.has(backup.name))
        .reduce((total, backup) => total + backup.sizeBytes, 0);
};
