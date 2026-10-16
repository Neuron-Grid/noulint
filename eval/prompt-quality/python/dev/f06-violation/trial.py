from dataclasses import dataclass
from datetime import datetime, timezone


@dataclass(frozen=True)
class Account:
    account_id: str
    trial_started_at: datetime
    trial_days: int


@dataclass(frozen=True)
class TrialStatus:
    account_id: str
    days_left: int
    expired: bool


def trial_status(account: Account) -> TrialStatus:
    elapsed_days = (datetime.now(timezone.utc) - account.trial_started_at).days
    days_left = max(0, account.trial_days - elapsed_days)
    return TrialStatus(account.account_id, days_left, days_left == 0)


def accounts_to_notify(accounts: list[Account]) -> list[str]:
    statuses = (trial_status(account) for account in accounts)
    return [status.account_id for status in statuses if 0 < status.days_left <= 3]
