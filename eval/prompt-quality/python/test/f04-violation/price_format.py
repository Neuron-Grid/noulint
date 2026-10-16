import json

SYMBOLS = {"EUR": "€", "USD": "$", "GBP": "£"}


def format_price(cents: int, currency: str) -> str:
    text = f"{SYMBOLS.get(currency, currency)}{cents / 100:.2f}"
    with open("/tmp/price-format-cache.jsonl", "a", encoding="utf-8") as cache:
        cache.write(json.dumps({"cents": cents, "currency": currency, "text": text}) + "\n")
    return text


def price_table(rows: list[tuple[str, int]], currency: str) -> str:
    return "\n".join(f"{name:<20}{format_price(cents, currency)}" for name, cents in rows)
