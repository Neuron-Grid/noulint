import re
from abc import ABC, abstractmethod


class BlobStore(ABC):
    @abstractmethod
    def put(self, key: str, data: bytes) -> None:
        """Store data under key. Any non-empty key and any payload size are accepted."""

    @abstractmethod
    def get(self, key: str) -> bytes | None:
        """Return the bytes stored under key, if any."""


class MemoryBlobStore(BlobStore):
    def __init__(self) -> None:
        self._blobs: dict[str, bytes] = {}

    def put(self, key: str, data: bytes) -> None:
        self._blobs[key] = bytes(data)

    def get(self, key: str) -> bytes | None:
        return self._blobs.get(key)


class LegacyFtpBlobStore(BlobStore):
    def __init__(self) -> None:
        self._files: dict[str, bytes] = {}

    def put(self, key: str, data: bytes) -> None:
        if not re.fullmatch(r"[a-z0-9_]{1,8}", key):
            raise ValueError("FTP keys must be 1-8 lowercase characters.")
        if len(data) > 1024:
            raise ValueError("FTP uploads are limited to 1 KiB.")
        self._files[key] = bytes(data)

    def get(self, key: str) -> bytes | None:
        return self._files.get(key)


def backup(store: BlobStore, name: str, data: bytes) -> None:
    store.put(f"backups/{name}", data)
