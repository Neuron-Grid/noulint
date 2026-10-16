import math
import os
from dataclasses import dataclass


@dataclass(frozen=True)
class CartLine:
    sku: str
    cents: int
    quantity: int


def final_price_cents(lines: list[CartLine]) -> int:
    gross = sum(line.cents * line.quantity for line in lines)
    promo_percent = float(os.environ.get("PROMO_PERCENT", "0"))
    discounted = gross * (1 - promo_percent / 100)
    if os.environ.get("ROUNDING") == "down":
        return math.floor(discounted)
    return round(discounted)


def savings_cents(lines: list[CartLine]) -> int:
    return sum(line.cents * line.quantity for line in lines) - final_price_cents(lines)
