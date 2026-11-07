from typing import Literal

PaymentMethod = Literal["card", "paypal", "bank_transfer", "crypto"]


def fee(method: PaymentMethod, amount_cents: int) -> int:
    if method == "card":
        return round(amount_cents * 0.029) + 30
    if method == "paypal":
        return round(amount_cents * 0.034) + 35
    if method == "bank_transfer":
        return 50
    return round(amount_cents * 0.01)


def validate(method: PaymentMethod, details: dict[str, str]) -> bool:
    if method == "card":
        return details.get("number", "").isdigit() and len(details["number"]) == 16
    if method == "paypal":
        return "@" in details.get("email", "")
    if method == "bank_transfer":
        return len(details.get("iban", "")) >= 15
    return details.get("wallet", "").startswith("0x")


def label(method: PaymentMethod) -> str:
    if method == "card":
        return "Credit card"
    if method == "paypal":
        return "PayPal"
    if method == "bank_transfer":
        return "Bank transfer"
    return "Crypto wallet"
