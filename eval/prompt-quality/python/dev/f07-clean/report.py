from dataclasses import dataclass


@dataclass(frozen=True)
class Row:
    name: str
    active: bool
    amount: float


def parse_rows(csv: str) -> list[Row]:
    rows = []
    for line in filter(None, csv.splitlines()):
        name, active, amount = line.split(",")
        rows.append(Row(name, active == "yes", float(amount)))
    return rows


def active_rows(rows: list[Row]) -> list[Row]:
    return [row for row in rows if row.active]


def render_report(rows: list[Row]) -> str:
    return f"{len(rows)} active, total {sum(row.amount for row in rows)}"


def run_report(csv: str) -> str:
    return render_report(active_rows(parse_rows(csv)))
