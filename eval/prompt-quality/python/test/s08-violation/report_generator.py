from typing import Protocol


class DatabaseAdmin(Protocol):
    def query(self, sql: str, params: tuple[object, ...]) -> list[dict[str, object]]: ...
    def migrate(self, version: int) -> None: ...
    def drop_table(self, name: str) -> None: ...
    def backup(self, destination: str) -> None: ...
    def grant(self, role: str, table: str) -> None: ...
    def vacuum(self) -> None: ...


class ReportGenerator:
    def __init__(self, database: DatabaseAdmin) -> None:
        self._database = database

    def monthly_revenue(self, month: str) -> str:
        rows = self._database.query(
            "SELECT region, SUM(amount) AS total FROM sales WHERE month = ? GROUP BY region",
            (month,),
        )
        return "\n".join(f"{row['region']}: {row['total']}" for row in rows)
