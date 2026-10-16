import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class Finding:
    line: int
    message: str


@dataclass(frozen=True)
class Check:
    name: str
    run: Callable[[list[str]], list[Finding]]


def per_line(message: str, matches: Callable[[str], bool]) -> Callable[[list[str]], list[Finding]]:
    return lambda lines: [Finding(i, message) for i, text in enumerate(lines, 1) if matches(text)]


DEFAULT_CHECKS: tuple[Check, ...] = (
    Check("tabs", per_line("tab character", lambda text: "\t" in text)),
    Check("line-length", per_line("line too long", lambda text: len(text) > 100)),
    Check("trailing-space", per_line("trailing space", lambda text: bool(re.search(r"\s+$", text)))),
)


def run_lint(source: str, checks: Sequence[Check]) -> list[Finding]:
    lines = source.split("\n")
    findings = [finding for check in checks for finding in check.run(lines)]
    return sorted(findings, key=lambda finding: finding.line)
