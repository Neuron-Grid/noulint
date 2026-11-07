from collections import Counter
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Sale:
    region: str
    amount: float


def parse_sales(text: str) -> list[Sale]:
    sales = []
    for line in text.splitlines():
        if line.strip():
            region, amount = line.split(",")
            sales.append(Sale(region, float(amount)))
    return sales


def summarize(sales: list[Sale]) -> list[tuple[str, float]]:
    totals: Counter[str] = Counter()
    for sale in sales:
        totals[sale.region] += sale.amount
    return sorted(totals.items(), key=lambda item: item[1], reverse=True)


def format_summary(totals: list[tuple[str, float]]) -> str:
    return "\n".join(f"{region}\t{total:.2f}" for region, total in totals)


def main(input_path: Path, output_path: Path) -> None:
    sales = parse_sales(input_path.read_text(encoding="utf-8"))
    output_path.write_text(format_summary(summarize(sales)) + "\n", encoding="utf-8")
