from abc import ABC, abstractmethod


class Connection(ABC):
    @abstractmethod
    def query(self, sql: str) -> list[str]: ...

    @abstractmethod
    def close(self) -> None:
        """Release the connection. Calling close more than once has no effect."""


class DirectConnection(Connection):
    def __init__(self) -> None:
        self._open = True

    def query(self, sql: str) -> list[str]:
        return [sql] if self._open else []

    def close(self) -> None:
        self._open = False


class PooledConnection(Connection):
    def __init__(self, pool: list[Connection]) -> None:
        self._pool = pool
        self._released = False

    def query(self, sql: str) -> list[str]:
        return [sql]

    def close(self) -> None:
        if self._released:
            raise RuntimeError("Connection already returned to the pool.")
        self._released = True
        self._pool.append(self)


def run_query(connection: Connection, sql: str) -> list[str]:
    try:
        return connection.query(sql)
    finally:
        connection.close()
