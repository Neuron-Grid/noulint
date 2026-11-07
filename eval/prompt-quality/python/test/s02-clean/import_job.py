import csv
import io
from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class ImportDependencies:
    read_text: Callable[[str], str]
    store: Callable[[list[dict[str, str]]], int]
    report: Callable[[str], None]


def parse_rows(text: str) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO(text)))


def run_import(dependencies: ImportDependencies, path: str) -> int:
    rows = parse_rows(dependencies.read_text(path))
    if not rows:
        dependencies.report(f"{path}: no rows")
        return 1
    stored = dependencies.store(rows)
    dependencies.report(f"{path}: stored {stored} of {len(rows)} rows")
    return 0 if stored == len(rows) else 1
