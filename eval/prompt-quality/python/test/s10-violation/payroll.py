import json
import sqlite3
import urllib.request
from dataclasses import dataclass


@dataclass(frozen=True)
class Employee:
    employee_id: str
    region: str
    annual_cents: int


class PayrollCalculator:
    def monthly_net(self, employee: Employee) -> int:
        url = f"https://tax-tables.example.gov/v2/rates?region={employee.region}"
        with urllib.request.urlopen(url) as response:
            rates = json.load(response)
        with sqlite3.connect("/var/lib/payroll/payroll.db") as connection:
            row = connection.execute(
                "SELECT bonus_cents FROM bonuses WHERE employee_id = ?", (employee.employee_id,)
            ).fetchone()
        gross = employee.annual_cents / 12 + (row[0] if row else 0)
        return round(gross * (1 - rates["income_tax"] - rates["social"]))
