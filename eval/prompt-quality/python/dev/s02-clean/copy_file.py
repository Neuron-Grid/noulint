import os
from pathlib import Path

CHUNK_BYTES = 64 * 1024


def copy_file(source: Path, destination: Path) -> int:
    if source.resolve() == destination.resolve():
        raise ValueError("Source and destination must differ.")
    if not source.is_file():
        raise ValueError(f"{source} is not a regular file.")
    copied = 0
    with source.open("rb") as reader:
        descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        with os.fdopen(descriptor, "wb") as writer:
            while chunk := reader.read(CHUNK_BYTES):
                writer.write(chunk)
                copied += len(chunk)
    return copied
