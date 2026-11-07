import logging
from dataclasses import dataclass
from typing import Protocol

MAX_BYTES = 5 * 1024 * 1024


class Storage(Protocol):
    def save(self, name: str, data: bytes) -> str: ...


@dataclass(frozen=True)
class UploadRequest:
    file_name: str
    data: bytes


def handle_upload(request: UploadRequest, storage: Storage, logger: logging.Logger) -> tuple[int, str]:
    if len(request.data) > MAX_BYTES:
        logger.warning("rejected %s: too large", request.file_name)
        return 413, "file too large"
    location = storage.save(request.file_name, request.data)
    logger.info("stored %s at %s", request.file_name, location)
    return 201, location
