from dataclasses import dataclass


@dataclass(frozen=True)
class Line:
    sku: str
    category: str
    cents: int
    quantity: int


@dataclass(frozen=True)
class Customer:
    loyalty_years: int


def checkout_total(lines: list[Line], customer: Customer, month: int) -> int:
    total = sum(line.cents * line.quantity for line in lines)

    books = [line for line in lines if line.category == "books"]
    book_units = sum(line.quantity for line in books)
    if book_units >= 3:
        total -= min(line.cents for line in books) * (book_units // 3)

    if month == 12:
        total = round(total * 0.9)

    if customer.loyalty_years >= 5:
        total -= 500
    elif customer.loyalty_years >= 2:
        total -= 200

    return max(0, total)
