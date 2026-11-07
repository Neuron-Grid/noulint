from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True)
class AuditEvent:
    at: str
    actor: str
    action: str


class AuditTrail:
    def __init__(self, clock: Callable[[], datetime], sink: Callable[[AuditEvent], None]) -> None:
        self._clock = clock
        self._sink = sink

    def record(self, actor: str, action: str) -> AuditEvent:
        event = AuditEvent(self._clock().isoformat(), actor, action)
        self._sink(event)
        return event


def record_login(trail: AuditTrail, user_id: str) -> AuditEvent:
    return trail.record(user_id, "login")
