import hashlib
import secrets


class UserAccount:
    def __init__(self, user_id: int, email: str) -> None:
        self.user_id = user_id
        self.email = email
        self._salt = ""
        self._password_hash = ""

    def set_password(self, password: str) -> None:
        self._salt = secrets.token_hex(16)
        self._password_hash = hashlib.sha256((self._salt + password).encode()).hexdigest()

    def check_password(self, password: str) -> bool:
        digest = hashlib.sha256((self._salt + password).encode()).hexdigest()
        return secrets.compare_digest(digest, self._password_hash)

    def welcome_email_html(self, product_name: str) -> str:
        return f"<h1>Welcome to {product_name}</h1><p>Your login is {self.email}.</p>"

    def to_csv_row(self) -> str:
        return f'{self.user_id},"{self.email}"'

    def insert_statement(self) -> str:
        return (
            "INSERT INTO users (id, email, password_hash, salt) VALUES "
            f"({self.user_id}, '{self.email}', '{self._password_hash}', '{self._salt}')"
        )
