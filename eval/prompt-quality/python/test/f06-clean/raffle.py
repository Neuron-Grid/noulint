import random
from dataclasses import dataclass


@dataclass(frozen=True)
class Entry:
    name: str
    tickets: int


def draw_winners(entries: list[Entry], count: int, rng: random.Random) -> list[str]:
    pool = [entry.name for entry in entries for _ in range(entry.tickets)]
    winners: list[str] = []
    while len(winners) < count and pool:
        name = pool.pop(rng.randrange(len(pool)))
        if name not in winners:
            winners.append(name)
    return winners


def reproducible_draw(entries: list[Entry], count: int, seed: int) -> list[str]:
    return draw_winners(entries, count, random.Random(seed))
