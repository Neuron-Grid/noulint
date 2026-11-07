from abc import ABC, abstractmethod
from typing import Generic, TypeVar

V = TypeVar("V")


class Cache(ABC, Generic[V]):
    @abstractmethod
    def get(self, key: str) -> V | None: ...

    @abstractmethod
    def set(self, key: str, value: V) -> None: ...


class DictCache(Cache[V]):
    def __init__(self) -> None:
        self._entries: dict[str, V] = {}

    def get(self, key: str) -> V | None:
        return self._entries.get(key)

    def set(self, key: str, value: V) -> None:
        self._entries[key] = value


class CountingCache(Cache[V]):
    def __init__(self, inner: Cache[V]) -> None:
        self._inner = inner
        self.hits = 0
        self.misses = 0

    def get(self, key: str) -> V | None:
        value = self._inner.get(key)
        if value is None:
            self.misses += 1
        else:
            self.hits += 1
        return value

    def set(self, key: str, value: V) -> None:
        self._inner.set(key, value)
