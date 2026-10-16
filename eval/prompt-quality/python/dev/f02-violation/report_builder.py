class ReportBuilder:
    def __init__(self) -> None:
        self._current: list[str] = []
        self._lines: list[str] = []

    def add_cell(self, value: str) -> "ReportBuilder":
        self._current.append(value.replace(",", " "))
        return self

    def end_row(self) -> "ReportBuilder":
        self._lines.append(",".join(self._current))
        self._current = []
        return self

    def rows(self) -> list[str]:
        return self._lines

    def build(self) -> str:
        return "\n".join(self._lines)


def append_footer(builder: ReportBuilder, total: int) -> None:
    builder.rows().append(f"total,{total}")


def sales_report(sales: list[tuple[str, int]]) -> str:
    builder = ReportBuilder()
    for region, amount in sales:
        builder.add_cell(region).add_cell(str(amount)).end_row()
    append_footer(builder, sum(amount for _, amount in sales))
    return builder.build()
