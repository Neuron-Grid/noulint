import secrets
from abc import ABC, abstractmethod


class IdSource(ABC):
    @abstractmethod
    def next_id(self) -> str:
        """Return a non-empty identifier that has not been returned before."""


class SequentialIds(IdSource):
    def __init__(self) -> None:
        self._counter = 0

    def next_id(self) -> str:
        self._counter += 1
        return f"id-{self._counter}"


class RandomHexIds(IdSource):
    def __init__(self) -> None:
        self._issued: set[str] = set()

    def next_id(self) -> str:
        """Always 32 lowercase hexadecimal characters, unique within this source."""
        candidate = secrets.token_hex(16)
        while candidate in self._issued:
            candidate = secrets.token_hex(16)
        self._issued.add(candidate)
        return candidate


def label(ids: IdSource, prefix: str) -> str:
    return f"{prefix}/{ids.next_id()}"
