from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Literal

Currency = Literal["EUR", "USD", "JPY"]

DECIMALS: dict[str, int] = {"EUR": 2, "USD": 2, "JPY": 0}


@dataclass(frozen=True)
class Money:
    cents: int
    currency: Currency


def add(left: Money, right: Money) -> Money | None:
    if left.currency != right.currency:
        return None
    return Money(left.cents + right.cents, left.currency)


def parse_money(text: str, currency: Currency) -> Money | None:
    try:
        value = Decimal(text)
    except InvalidOperation:
        return None
    return Money(int(value.scaleb(DECIMALS[currency])), currency)


def format_money(money: Money) -> str:
    places = DECIMALS[money.currency]
    return f"{Decimal(money.cents).scaleb(-places):.{places}f} {money.currency}"
