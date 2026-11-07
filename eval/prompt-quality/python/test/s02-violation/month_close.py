from dataclasses import dataclass


@dataclass(frozen=True)
class Entry:
    account_id: str
    amount_cents: int
    date: str
    paid: bool


def close_month(entries: list[Entry], month: str, annual_rate: float) -> dict[str, object]:
    balances: dict[str, int] = {}
    for entry in entries:
        balances[entry.account_id] = balances.get(entry.account_id, 0) + entry.amount_cents
    statements = []
    interest_total = 0
    for account_id, balance in balances.items():
        interest = round(balance * annual_rate / 12) if balance > 0 else 0
        late_fee = 1500 if any(e.account_id == account_id and not e.paid for e in entries) else 0
        interest_total += interest
        statements.append(
            f"Statement {month} for {account_id}\n"
            f"Balance: {balance / 100:.2f}\nInterest: {interest / 100:.2f}\nLate fee: {late_fee / 100:.2f}"
        )
    archived = [entry for entry in entries if entry.paid and entry.date < f"{month}-01"]
    kept = [entry for entry in entries if entry not in archived]
    tax_report = f"month={month};interest_paid={interest_total};withholding={round(interest_total * 0.25)}"
    return {"kept": kept, "archived": archived, "statements": statements, "tax_report": tax_report}
