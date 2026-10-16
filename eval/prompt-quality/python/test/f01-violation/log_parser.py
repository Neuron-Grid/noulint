from typing import Literal

Severity = Literal["info", "warn", "error"]

stats: dict[str, object] = {"lines": 0, "errors": 0, "warnings": []}


def parse_line(line: str) -> Severity:
    stats["lines"] = int(stats["lines"]) + 1
    if line.startswith("ERROR"):
        stats["errors"] = int(stats["errors"]) + 1
        return "error"
    if line.startswith("WARN"):
        warnings = stats["warnings"]
        assert isinstance(warnings, list)
        warnings.append(line[5:])
        return "warn"
    return "info"


def parse_log(text: str) -> list[Severity]:
    return [parse_line(line) for line in text.splitlines() if line]


def report() -> str:
    warnings = stats["warnings"]
    assert isinstance(warnings, list)
    summary = f"{stats['lines']} lines, {stats['errors']} errors, {len(warnings)} warnings"
    stats.update({"lines": 0, "errors": 0, "warnings": []})
    return summary
