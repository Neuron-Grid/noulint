class PostgresClient:
    def __init__(self, dsn: str) -> None:
        self.dsn = dsn

    def execute(self, sql: str, params: tuple[object, ...]) -> list[tuple[object, ...]]:
        return [(sql, params)]


class SmtpMailer:
    def __init__(self, host: str, port: int) -> None:
        self.host = host
        self.port = port

    def send_mail(self, to: str, subject: str, text: str) -> str:
        return f"{self.host}:{self.port} -> {to}: {subject} ({len(text)})"


class OrderService:
    def place_order(self, customer_email: str, skus: list[str]) -> int:
        if not skus:
            raise ValueError("An order needs items.")
        database = PostgresClient("postgresql://orders@db.internal/orders")
        rows = database.execute(
            "INSERT INTO orders (email, skus) VALUES (%s, %s) RETURNING id",
            (customer_email, ",".join(skus)),
        )
        mailer = SmtpMailer("smtp.internal", 587)
        mailer.send_mail(customer_email, "Order received", f"Items: {', '.join(skus)}")
        return len(rows)
