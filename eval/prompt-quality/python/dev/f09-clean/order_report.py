from collections import Counter
from dataclasses import dataclass


@dataclass(frozen=True)
class Order:
    customer: str
    amount: float
    currency: str


def parse_order(line: str) -> Order | None:
    parts = line.strip().split(",")
    if len(parts) != 3:
        return None
    customer, amount_text, currency = parts
    try:
        amount = float(amount_text)
    except ValueError:
        return None
    return Order(customer, amount, currency) if customer and amount >= 0 else None


def to_eur(order: Order, eur_per_usd: float) -> float:
    return order.amount * eur_per_usd if order.currency == "USD" else order.amount


def totals_by_customer(orders: list[Order], eur_per_usd: float) -> list[tuple[str, float]]:
    totals: Counter[str] = Counter()
    for order in orders:
        totals[order.customer] += to_eur(order, eur_per_usd)
    return totals.most_common()


def render_totals(totals: list[tuple[str, float]]) -> str:
    return "\n".join(["customer,total_eur", *(f"{name},{total:.2f}" for name, total in totals)])


def order_report(csv: str, eur_per_usd: float) -> str:
    orders = [order for line in csv.splitlines() if (order := parse_order(line))]
    return render_totals(totals_by_customer(orders, eur_per_usd))
