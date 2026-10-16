from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class Employee:
    employee_id: str
    region: str
    annual_cents: int


@dataclass(frozen=True)
class Rates:
    income_tax: float
    social: float


@dataclass(frozen=True)
class PayrollDependencies:
    load_rates: Callable[[str], Rates]
    bonus_for: Callable[[str], int]


def monthly_net(employee: Employee, dependencies: PayrollDependencies) -> int:
    rates = dependencies.load_rates(employee.region)
    gross = employee.annual_cents / 12 + dependencies.bonus_for(employee.employee_id)
    return round(gross * (1 - rates.income_tax - rates.social))


def payroll_run(employees: list[Employee], dependencies: PayrollDependencies) -> list[int]:
    return [monthly_net(employee, dependencies) for employee in employees]
