from abc import ABC, abstractmethod
from collections.abc import Callable


class LogWriter(ABC):
    @abstractmethod
    def write(self, line: str) -> None: ...

    @abstractmethod
    def flush(self) -> None:
        """Make every previously written line visible to readers."""


class BufferedFileWriter(LogWriter):
    def __init__(self, persist: Callable[[str], None]) -> None:
        self._persist = persist
        self._pending: list[str] = []

    def write(self, line: str) -> None:
        self._pending.append(line)

    def flush(self) -> None:
        self._persist("\n".join(self._pending))
        self._pending.clear()


class ConsoleWriter(LogWriter):
    def write(self, line: str) -> None:
        print(line, flush=True)

    def flush(self) -> None:
        # Every line is printed with flush=True, so it is already visible.
        return None
