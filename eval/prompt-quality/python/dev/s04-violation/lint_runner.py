import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Finding:
    line: int
    message: str


def _check_tabs(lines: list[str]) -> list[Finding]:
    return [Finding(i, "tab character") for i, text in enumerate(lines, 1) if "\t" in text]


def _check_line_length(lines: list[str]) -> list[Finding]:
    return [Finding(i, "line too long") for i, text in enumerate(lines, 1) if len(text) > 100]


def _check_trailing_space(lines: list[str]) -> list[Finding]:
    return [Finding(i, "trailing space") for i, text in enumerate(lines, 1) if re.search(r"\s+$", text)]


def run_lint(source: str) -> list[Finding]:
    lines = source.split("\n")
    findings: list[Finding] = []
    findings.extend(_check_tabs(lines))
    findings.extend(_check_line_length(lines))
    findings.extend(_check_trailing_space(lines))
    return sorted(findings, key=lambda finding: finding.line)


def enabled_check_names() -> list[str]:
    return ["tabs", "line-length", "trailing-space"]
