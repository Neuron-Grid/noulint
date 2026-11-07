import os
from dataclasses import dataclass
from datetime import datetime, timedelta


@dataclass(frozen=True)
class Backup:
    name: str
    created_at: datetime
    size_bytes: int


@dataclass(frozen=True)
class RetentionPolicy:
    keep_days: int
    keep_latest: int


def backups_to_remove(
    backups: list[Backup], policy: RetentionPolicy, now: datetime
) -> list[str]:
    newest_first = sorted(backups, key=lambda backup: backup.created_at, reverse=True)
    return [
        backup.name
        for backup in newest_first[policy.keep_latest:]
        if now - backup.created_at > timedelta(days=policy.keep_days)
    ]


def reclaimable_bytes(
    backups: list[Backup], policy: RetentionPolicy, now: datetime
) -> int:
    removed = set(backups_to_remove(backups, policy, now))
    return sum(backup.size_bytes for backup in backups if backup.name in removed)


def _whole_number(text: str | None, fallback: int) -> int:
    if text is None or not text.isdigit():
        return fallback
    return int(text)


def read_retention_policy() -> RetentionPolicy:
    return RetentionPolicy(
        keep_days=_whole_number(os.environ.get("BACKUP_KEEP_DAYS"), 30),
        keep_latest=_whole_number(os.environ.get("BACKUP_KEEP_LATEST"), 3),
    )
