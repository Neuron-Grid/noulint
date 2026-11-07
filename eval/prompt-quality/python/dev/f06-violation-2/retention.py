import os
from dataclasses import dataclass
from datetime import datetime, timedelta


@dataclass(frozen=True)
class Backup:
    name: str
    created_at: datetime
    size_bytes: int


def _whole_number(text: str | None, fallback: int) -> int:
    if text is None or not text.isdigit():
        return fallback
    return int(text)


def backups_to_remove(backups: list[Backup], now: datetime) -> list[str]:
    keep_days = _whole_number(os.environ.get("BACKUP_KEEP_DAYS"), 30)
    keep_latest = _whole_number(os.environ.get("BACKUP_KEEP_LATEST"), 3)
    newest_first = sorted(backups, key=lambda backup: backup.created_at, reverse=True)
    return [
        backup.name
        for backup in newest_first[keep_latest:]
        if now - backup.created_at > timedelta(days=keep_days)
    ]


def reclaimable_bytes(backups: list[Backup], now: datetime) -> int:
    removed = set(backups_to_remove(backups, now))
    return sum(backup.size_bytes for backup in backups if backup.name in removed)
