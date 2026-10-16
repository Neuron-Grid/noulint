from dataclasses import dataclass


@dataclass(frozen=True)
class Order:
    order_id: str
    customer_id: str
    total_cents: int


@dataclass(frozen=True)
class CustomerOrders:
    customer_id: str
    order_ids: tuple[str, ...]
    total_cents: int


def group_by_customer(orders: list[Order]) -> list[CustomerOrders]:
    order_ids: dict[str, list[str]] = {}
    totals: dict[str, int] = {}
    for order in orders:
        order_ids.setdefault(order.customer_id, []).append(order.order_id)
        totals[order.customer_id] = totals.get(order.customer_id, 0) + order.total_cents
    return [
        CustomerOrders(customer_id, tuple(ids), totals[customer_id])
        for customer_id, ids in order_ids.items()
    ]
