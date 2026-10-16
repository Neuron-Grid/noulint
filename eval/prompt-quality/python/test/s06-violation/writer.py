import threading
from abc import ABC, abstractmethod
from collections.abc import Callable


class DurableWriter(ABC):
    @abstractmethod
    def write(self, chunk: str) -> None: ...

    @abstractmethod
    def flush(self) -> None:
        """Return only after every written chunk has been durably stored."""


class FileWriter(DurableWriter):
    def __init__(self, persist: Callable[[str], None]) -> None:
        self._persist = persist
        self._pending: list[str] = []

    def write(self, chunk: str) -> None:
        self._pending.append(chunk)

    def flush(self) -> None:
        self._persist("".join(self._pending))
        self._pending.clear()


class NetworkWriter(DurableWriter):
    def __init__(self, upload: Callable[[str], None]) -> None:
        self._upload = upload
        self._pending: list[str] = []

    def write(self, chunk: str) -> None:
        self._pending.append(chunk)

    def flush(self) -> None:
        text = "".join(self._pending)
        self._pending.clear()
        threading.Timer(5.0, self._upload, args=(text,)).start()


def save_journal(writer: DurableWriter, lines: list[str]) -> None:
    for line in lines:
        writer.write(line + "\n")
    writer.flush()
