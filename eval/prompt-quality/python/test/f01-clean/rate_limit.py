from dataclasses import dataclass


class TokenBucket:
    def __init__(self, capacity: float, refill_per_second: float, now: float) -> None:
        self._capacity = capacity
        self._refill_per_second = refill_per_second
        self._tokens = capacity
        self._updated_at = now

    def try_take(self, now: float) -> bool:
        elapsed = now - self._updated_at
        self._tokens = min(self._capacity, self._tokens + elapsed * self._refill_per_second)
        self._updated_at = now
        if self._tokens < 1:
            return False
        self._tokens -= 1
        return True


@dataclass(frozen=True)
class Request:
    client_id: str
    path: str


def handle_request(limiter: TokenBucket, request: Request, now: float) -> tuple[int, str]:
    if limiter.try_take(now):
        return 200, f"served {request.path}"
    return 429, "slow down"
