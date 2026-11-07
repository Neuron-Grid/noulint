from dataclasses import dataclass


@dataclass(frozen=True)
class Tenant:
    tenant_id: str
    currency: str
    markup_percent: float


@dataclass(frozen=True)
class Product:
    sku: str
    base_cents: int


_current_tenant = Tenant("default", "USD", 0.0)


def set_tenant(tenant: Tenant) -> None:
    global _current_tenant
    _current_tenant = tenant


def price_for(product: Product) -> int:
    return round(product.base_cents * (1 + _current_tenant.markup_percent / 100))


def price_label(product: Product) -> str:
    return f"{price_for(product) / 100:.2f} {_current_tenant.currency}"


def catalog_labels(products: list[Product]) -> list[str]:
    return [f"{product.sku}: {price_label(product)}" for product in products]
