from dataclasses import dataclass


@dataclass(frozen=True)
class Row:
    name: str
    active: bool
    amount: float


class ReportJob:
    def __init__(self) -> None:
        self.rows: list[Row] = []
        self.active: list[Row] = []
        self.total = 0.0
        self.output = ""

    def load(self, csv: str) -> None:
        self.rows = []
        for line in filter(None, csv.splitlines()):
            name, active, amount = line.split(",")
            self.rows.append(Row(name, active == "yes", float(amount)))

    def filter_active(self) -> None:
        self.active = [row for row in self.rows if row.active]

    def compute_totals(self) -> None:
        self.total = sum(row.amount for row in self.active)

    def render(self) -> None:
        self.output = f"{len(self.active)} active, total {self.total}"


def run_report(csv: str) -> str:
    job = ReportJob()
    job.load(csv)
    job.filter_active()
    job.compute_totals()
    job.render()
    return job.output
