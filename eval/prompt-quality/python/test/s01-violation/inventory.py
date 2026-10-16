import math
from dataclasses import dataclass
from typing import Literal


@dataclass
class StockItem:
    sku: str
    on_hand: int
    cost_cents: int
    supplier_email: str


class InventoryManager:
    def __init__(self) -> None:
        self._items: dict[str, StockItem] = {}

    def import_csv(self, text: str) -> int:
        for line in text.splitlines()[1:]:
            sku, on_hand, cost, supplier_email = line.split(";")
            if sku:
                self._items[sku] = StockItem(sku, int(on_hand), int(cost), supplier_email)
        return len(self._items)

    def adjust(self, sku: str, delta: int) -> None:
        item = self._items.get(sku)
        if item is not None:
            item.on_hand = max(0, item.on_hand + delta)

    def retail_price_cents(self, sku: str, season: Literal["regular", "holiday"]) -> int:
        cost = self._items[sku].cost_cents if sku in self._items else 0
        markup = 1.6 if season == "holiday" else 1.4
        return math.ceil(cost * markup / 5) * 5

    def reorder_email(self, sku: str) -> str | None:
        item = self._items.get(sku)
        if item is None or item.on_hand > 10:
            return None
        return f"To: {item.supplier_email}\nSubject: Reorder {sku}\n\nPlease ship 50 units of {sku}."
