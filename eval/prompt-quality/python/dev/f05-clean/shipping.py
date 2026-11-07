import math
from types import MappingProxyType
from typing import Literal

Zone = Literal["domestic", "neighbor", "overseas"]

RATE_CENTS_PER_KG = MappingProxyType({"domestic": 450, "neighbor": 900, "overseas": 2100})
MINIMUM_CENTS = 300


def shipping_cost(weight_kg: float, zone: Zone) -> int:
    return max(MINIMUM_CENTS, math.ceil(weight_kg * RATE_CENTS_PER_KG[zone]))


def cheapest_zone(weight_kg: float, zones: list[Zone]) -> Zone | None:
    return min(zones, key=lambda zone: shipping_cost(weight_kg, zone), default=None)
