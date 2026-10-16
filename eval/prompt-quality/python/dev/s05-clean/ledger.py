from abc import ABC, abstractmethod


class Ledger(ABC):
    @abstractmethod
    def debit(self, account_id: str, amount_cents: int) -> None:
        """Debit amount_cents. The amount must be a positive int; others raise ValueError."""

    @abstractmethod
    def balance(self, account_id: str) -> int: ...


class InMemoryLedger(Ledger):
    def __init__(self) -> None:
        self._balances: dict[str, int] = {}

    def debit(self, account_id: str, amount_cents: int) -> None:
        if not isinstance(amount_cents, int) or amount_cents <= 0:
            raise ValueError("Debit amount must be a positive integer.")
        self._balances[account_id] = self.balance(account_id) - amount_cents

    def balance(self, account_id: str) -> int:
        return self._balances.get(account_id, 0)


def charge_fee(ledger: Ledger, account_id: str) -> None:
    ledger.debit(account_id, 250)
