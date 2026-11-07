import csv
from abc import ABC, abstractmethod
from collections.abc import Callable
from pathlib import Path

Row = dict[str, str]


class DataSource(ABC):
    @abstractmethod
    def read(self) -> list[Row]: ...

    @abstractmethod
    def write(self, row: Row) -> None: ...

    @abstractmethod
    def subscribe(self, on_change: Callable[[Row], None]) -> Callable[[], None]: ...

    @abstractmethod
    def begin_transaction(self) -> None: ...


class CsvFileSource(DataSource):
    def __init__(self, path: Path, columns: list[str]) -> None:
        self._path = path
        self._columns = columns

    def read(self) -> list[Row]:
        with self._path.open(newline="", encoding="utf-8") as handle:
            return list(csv.DictReader(handle, fieldnames=self._columns))

    def write(self, row: Row) -> None:
        with self._path.open("a", newline="", encoding="utf-8") as handle:
            csv.DictWriter(handle, fieldnames=self._columns).writerow(row)

    def subscribe(self, on_change: Callable[[Row], None]) -> Callable[[], None]:
        raise NotImplementedError("CSV files cannot be subscribed to.")

    def begin_transaction(self) -> None:
        raise NotImplementedError("CSV files do not support transactions.")
