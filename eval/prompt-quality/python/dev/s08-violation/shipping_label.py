from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class Address:
    name: str
    street: str
    city: str
    postcode: str


class OrderRepository(Protocol):
    def create(self, customer_id: str, skus: list[str]) -> str: ...
    def cancel(self, order_id: str) -> None: ...
    def refund(self, order_id: str, amount_cents: int) -> None: ...
    def find_address(self, order_id: str) -> Address | None: ...
    def update_address(self, order_id: str, address: Address) -> None: ...
    def export_csv(self) -> str: ...
    def purge_older_than(self, days: int) -> int: ...


def shipping_label(orders: OrderRepository, order_id: str) -> str | None:
    address = orders.find_address(order_id)
    if address is None:
        return None
    return "\n".join([address.name, address.street, f"{address.postcode} {address.city}"])
