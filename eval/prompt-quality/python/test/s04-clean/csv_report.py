import csv
import io
from dataclasses import dataclass


@dataclass(frozen=True)
class SaleRow:
    date: str
    region: str
    cents: int


def write_sales_csv(rows: list[SaleRow]) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(["date", "region", "amount"])
    writer.writerows([row.date, row.region, f"{row.cents / 100:.2f}"] for row in rows)
    return buffer.getvalue()
