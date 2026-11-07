from dataclasses import dataclass


@dataclass(frozen=True)
class OrderLine:
    sku: str
    quantity: int
    unit_cents: int


def subtotal_cents(lines: list[OrderLine]) -> int:
    total = 0
    for line in lines:
        total += line.quantity * line.unit_cents
    return total


def format_subtotal(lines: list[OrderLine]) -> str:
    return f"{subtotal_cents(lines) / 100:.2f} across {len(lines)} lines"
