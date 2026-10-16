import math
from dataclasses import dataclass


@dataclass(frozen=True)
class Circle:
    radius: float


@dataclass(frozen=True)
class Rectangle:
    width: float
    height: float


@dataclass(frozen=True)
class Triangle:
    base: float
    height: float


Shape = Circle | Rectangle | Triangle


def area(shape: Shape) -> float:
    match shape:
        case Circle(radius):
            return math.pi * radius**2
        case Rectangle(width, height):
            return width * height
        case Triangle(base, height):
            return base * height / 2


def total_area(shapes: list[Shape]) -> float:
    return sum(area(shape) for shape in shapes)
