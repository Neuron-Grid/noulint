from enum import Enum


class OrderStatus(Enum):
    PENDING = "pending"
    SHIPPED = "shipped"
    DELIVERED = "delivered"
    CANCELLED = "cancelled"


def status_label(status: OrderStatus) -> str:
    match status:
        case OrderStatus.PENDING:
            return "Waiting for shipment"
        case OrderStatus.SHIPPED:
            return "On its way"
        case OrderStatus.DELIVERED:
            return "Delivered"
        case OrderStatus.CANCELLED:
            return "Cancelled"


def can_cancel(status: OrderStatus) -> bool:
    return status is OrderStatus.PENDING


def is_final(status: OrderStatus) -> bool:
    return status in (OrderStatus.DELIVERED, OrderStatus.CANCELLED)
