import json
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone


@dataclass(frozen=True)
class Customer:
    customer_id: str
    email: str
    years_active: int
    orders_this_year: int


def is_eligible_for_loyalty_discount(customer: Customer) -> bool:
    eligible = customer.years_active >= 3 or customer.orders_this_year > 12
    with open("/var/log/shop/eligibility.log", "a", encoding="utf-8") as log:
        log.write(f"{datetime.now(timezone.utc).isoformat()} {customer.customer_id} {eligible}\n")
    if eligible:
        body = json.dumps({"to": customer.email, "template": "loyalty-unlocked"}).encode()
        urllib.request.urlopen(
            urllib.request.Request("https://mail.internal.example/send", data=body, method="POST")
        )
    return eligible


def discounted_price(customer: Customer, cents: int) -> int:
    return round(cents * 0.9) if is_eligible_for_loyalty_discount(customer) else cents
