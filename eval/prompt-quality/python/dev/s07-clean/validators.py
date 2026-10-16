from collections.abc import Callable, Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class Valid:
    pass


@dataclass(frozen=True)
class Invalid:
    message: str


Verdict = Valid | Invalid
Validator = Callable[[str], Verdict]


def non_empty(value: str) -> Verdict:
    return Valid() if value.strip() else Invalid("required")


def max_length(limit: int) -> Validator:
    return lambda value: Valid() if len(value) <= limit else Invalid(f"at most {limit} characters")


def run_validators(value: str, validators: Sequence[Validator]) -> list[str]:
    verdicts = (validator(value) for validator in validators)
    return [verdict.message for verdict in verdicts if isinstance(verdict, Invalid)]


def username_errors(value: str) -> list[str]:
    return run_validators(value, [non_empty, max_length(20)])
