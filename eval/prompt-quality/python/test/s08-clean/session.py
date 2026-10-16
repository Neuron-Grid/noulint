from dataclasses import dataclass
from typing import Protocol


class Clock(Protocol):
    def now(self) -> float: ...


@dataclass(frozen=True)
class Session:
    user_id: str
    issued_at: float
    max_age: float


def is_expired(session: Session, clock: Clock) -> bool:
    return clock.now() - session.issued_at > session.max_age


def active_user_ids(sessions: list[Session], clock: Clock) -> list[str]:
    return [session.user_id for session in sessions if not is_expired(session, clock)]
