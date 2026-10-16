from dataclasses import dataclass


@dataclass(frozen=True)
class Constant:
    delay_ms: int


@dataclass(frozen=True)
class Linear:
    step_ms: int
    max_ms: int


@dataclass(frozen=True)
class Exponential:
    base_ms: int
    factor: float
    max_ms: int


BackoffPolicy = Constant | Linear | Exponential


def delay_for(policy: BackoffPolicy, attempt: int) -> float:
    match policy:
        case Constant(delay_ms):
            return delay_ms
        case Linear(step_ms, max_ms):
            return min(max_ms, step_ms * attempt)
        case Exponential(base_ms, factor, max_ms):
            return min(max_ms, base_ms * factor ** (attempt - 1))


def schedule(policy: BackoffPolicy, attempts: int) -> list[float]:
    return [delay_for(policy, attempt) for attempt in range(1, attempts + 1)]


def total_wait_ms(policy: BackoffPolicy, attempts: int) -> float:
    return sum(schedule(policy, attempts))
