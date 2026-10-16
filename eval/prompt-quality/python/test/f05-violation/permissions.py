from contextvars import ContextVar
from dataclasses import dataclass


@dataclass(frozen=True)
class User:
    user_id: str
    roles: frozenset[str]


@dataclass(frozen=True)
class Document:
    doc_id: str
    owner_id: str
    locked: bool


current_user: ContextVar[User | None] = ContextVar("current_user", default=None)


def can_edit(document: Document) -> bool:
    user = current_user.get()
    if user is None or document.locked:
        return False
    return user.user_id == document.owner_id or "editor" in user.roles


def editable_ids(documents: list[Document]) -> list[str]:
    return [document.doc_id for document in documents if can_edit(document)]
