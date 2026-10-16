from typing import Any

Context = dict[str, Any]


def _price_items(context: Context) -> None:
    context["subtotal"] = sum(item["cents"] * item["quantity"] for item in context["items"])


def _apply_coupon(context: Context) -> None:
    context["discount"] = context["subtotal"] * 0.1 if context.get("coupon") == "SPRING" else 0


def _add_tax(context: Context) -> None:
    base = context["subtotal"] - context["discount"]
    context["tax"] = base * context.get("tax_rate", 0.2)
    context["total"] = base + context["tax"]


STEPS = (_price_items, _apply_coupon, _add_tax)


def run_checkout(context: Context) -> Context:
    for step in STEPS:
        step(context)
    return context
