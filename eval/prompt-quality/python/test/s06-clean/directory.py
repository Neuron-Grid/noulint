from abc import ABC, abstractmethod
from dataclasses import dataclass


@dataclass(frozen=True)
class User:
    user_id: str
    name: str


class UserDirectory(ABC):
    @abstractmethod
    def find(self, user_id: str) -> User | None:
        """Return the user with user_id, or None when no such user exists."""


class DictDirectory(UserDirectory):
    def __init__(self, users: list[User]) -> None:
        self._users = {user.user_id: user for user in users}

    def find(self, user_id: str) -> User | None:
        return self._users.get(user_id)


def display_name(directory: UserDirectory, user_id: str) -> str:
    user = directory.find(user_id)
    return user.name if user else f"unknown user {user_id}"
