from dataclasses import dataclass


@dataclass(frozen=True)
class Item:
    cents: int
    quantity: int


@dataclass(frozen=True)
class Priced:
    subtotal: float


@dataclass(frozen=True)
class Discounted:
    subtotal: float
    discount: float


@dataclass(frozen=True)
class Invoice:
    subtotal: float
    discount: float
    tax: float
    total: float


def price(items: list[Item]) -> Priced:
    return Priced(sum(item.cents * item.quantity for item in items))


def apply_coupon(priced: Priced, coupon: str | None) -> Discounted:
    return Discounted(priced.subtotal, priced.subtotal * 0.1 if coupon == "SPRING" else 0.0)


def add_tax(discounted: Discounted, tax_rate: float) -> Invoice:
    base = discounted.subtotal - discounted.discount
    return Invoice(discounted.subtotal, discounted.discount, base * tax_rate, base * (1 + tax_rate))


def checkout(items: list[Item], coupon: str | None, tax_rate: float) -> Invoice:
    return add_tax(apply_coupon(price(items), coupon), tax_rate)
