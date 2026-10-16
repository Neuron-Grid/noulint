from typing import Protocol


class OrderStore(Protocol):
    def insert(self, email: str, skus: list[str]) -> int: ...


class Notifier(Protocol):
    def order_placed(self, email: str, order_id: int) -> None: ...


class OrderService:
    def __init__(self, store: OrderStore, notifier: Notifier) -> None:
        self._store = store
        self._notifier = notifier

    def place_order(self, email: str, skus: list[str]) -> int:
        if not skus:
            raise ValueError("An order needs items.")
        order_id = self._store.insert(email, skus)
        self._notifier.order_placed(email, order_id)
        return order_id


class InMemoryOrderStore:
    def __init__(self) -> None:
        self._orders: list[tuple[str, tuple[str, ...]]] = []

    def insert(self, email: str, skus: list[str]) -> int:
        self._orders.append((email, tuple(skus)))
        return len(self._orders)


class ConsoleNotifier:
    def order_placed(self, email: str, order_id: int) -> None:
        print(f"order {order_id} placed for {email}")


def main() -> None:
    service = OrderService(InMemoryOrderStore(), ConsoleNotifier())
    service.place_order("ada@example.com", ["book-1", "pen-3"])
