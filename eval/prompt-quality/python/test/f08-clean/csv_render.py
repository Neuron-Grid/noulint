from collections.abc import Callable, Sequence
from typing import TypeVar

T = TypeVar("T")


def _escape(value: object) -> str:
    text = str(value)
    if any(char in text for char in ',"\n'):
        return '"' + text.replace('"', '""') + '"'
    return text


def render_csv(rows: Sequence[T], columns: Sequence[tuple[str, Callable[[T], object]]]) -> str:
    out = [",".join(_escape(header) for header, _ in columns)]
    for row in rows:
        out.append(",".join(_escape(value(row)) for _, value in columns))
    return "\n".join(out)
