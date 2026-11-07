from dataclasses import dataclass
from datetime import datetime, timezone


@dataclass(frozen=True)
class Account:
    account_id: str
    trial_started_at: datetime
    trial_days: int


def days_left(account: Account, now: datetime) -> int:
    return max(0, account.trial_days - (now - account.trial_started_at).days)


def expiring_soon(accounts: list[Account], now: datetime) -> list[str]:
    return [
        account.account_id
        for account in accounts
        if 0 < days_left(account, now) <= 3
    ]


def main(accounts: list[Account]) -> None:
    now = datetime.now(timezone.utc)
    for account_id in expiring_soon(accounts, now):
        print(account_id)
