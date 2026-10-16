from collections.abc import Callable
from typing import Protocol


class Readable(Protocol):
    def read(self, max_bytes: int) -> bytes: ...


class Seekable(Protocol):
    def seek(self, offset: int) -> None: ...
    def position(self) -> int: ...


class MemoryFile:
    def __init__(self, data: bytes) -> None:
        self._data = data
        self._offset = 0

    def read(self, max_bytes: int) -> bytes:
        chunk = self._data[self._offset : self._offset + max_bytes]
        self._offset += len(chunk)
        return chunk

    def seek(self, offset: int) -> None:
        self._offset = max(0, min(offset, len(self._data)))

    def position(self) -> int:
        return self._offset


class SocketStream:
    def __init__(self, receive: Callable[[int], bytes]) -> None:
        self._receive = receive

    def read(self, max_bytes: int) -> bytes:
        return self._receive(max_bytes)


def read_all(stream: Readable, chunk_size: int = 4096) -> bytes:
    chunks = []
    while chunk := stream.read(chunk_size):
        chunks.append(chunk)
    return b"".join(chunks)
