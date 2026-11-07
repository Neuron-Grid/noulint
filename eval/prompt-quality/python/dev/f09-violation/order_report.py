def order_report(csv: str, eur_per_usd: float) -> str:
    totals: dict[str, float] = {}
    rejected = []
    for raw in csv.splitlines():
        parts = raw.strip().split(",")
        if len(parts) != 3:
            rejected.append(raw)
            continue
        customer, amount_text, currency = parts
        try:
            amount = float(amount_text)
        except ValueError:
            rejected.append(raw)
            continue
        if not customer or amount < 0:
            rejected.append(raw)
            continue
        eur = amount * eur_per_usd if currency == "USD" else amount
        totals[customer] = totals.get(customer, 0.0) + eur
    lines = ["customer,total_eur"]
    for customer, total in sorted(totals.items(), key=lambda item: -item[1]):
        lines.append(f"{customer},{total:.2f}")
    lines.append(f"rejected,{len(rejected)}")
    return "\n".join(lines)
