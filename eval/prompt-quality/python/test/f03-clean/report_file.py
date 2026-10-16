import os
from pathlib import Path


def save_report(directory: Path, name: str, text: str) -> Path:
    if "/" in name or name.startswith("."):
        raise ValueError(f"Unsafe report name: {name}")
    target = directory / name
    temporary = directory / f".{name}.tmp"
    try:
        with temporary.open("x", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, target)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return target
