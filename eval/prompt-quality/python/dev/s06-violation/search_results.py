from abc import ABC, abstractmethod
from dataclasses import dataclass


@dataclass(frozen=True)
class Hit:
    doc_id: str
    score: float


class RankedResults(ABC):
    @abstractmethod
    def top(self, n: int) -> list[Hit]:
        """Return at most n hits, sorted by descending score."""


class ScoredResults(RankedResults):
    def __init__(self, hits: list[Hit]) -> None:
        self._hits = list(hits)

    def top(self, n: int) -> list[Hit]:
        return sorted(self._hits, key=lambda hit: hit.score, reverse=True)[:n]


class StreamingResults(RankedResults):
    def __init__(self) -> None:
        self._received: list[Hit] = []

    def accept(self, hit: Hit) -> None:
        self._received.append(hit)

    def top(self, n: int) -> list[Hit]:
        return self._received[:n]


def best_hit(results: RankedResults) -> Hit | None:
    hits = results.top(1)
    return hits[0] if hits else None
