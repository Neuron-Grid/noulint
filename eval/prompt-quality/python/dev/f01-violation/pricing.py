from dataclasses import dataclass

COUPON_PERCENT = {"WELCOME10": 10, "VIP20": 20}

applied_coupons: list[str] = []
last_total_cents = 0


@dataclass(frozen=True)
class LineItem:
    sku: str
    unit_cents: int
    quantity: int


def apply_coupon(code: str) -> bool:
    if code not in COUPON_PERCENT:
        return False
    applied_coupons.append(code)
    return True


def cart_total(items: list[LineItem]) -> int:
    global last_total_cents
    gross = sum(item.unit_cents * item.quantity for item in items)
    percent = min(50, sum(COUPON_PERCENT[code] for code in applied_coupons))
    last_total_cents = round(gross * (1 - percent / 100))
    return last_total_cents


def receipt_line() -> str:
    return f"Total: {last_total_cents / 100:.2f} ({len(applied_coupons)} coupons)"


def reset_cart() -> None:
    global last_total_cents
    applied_coupons.clear()
    last_total_cents = 0
