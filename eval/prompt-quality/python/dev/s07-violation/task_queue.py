from abc import ABC, abstractmethod
from collections import deque
from dataclasses import dataclass


@dataclass(frozen=True)
class Task:
    task_id: str
    payload: str


class TaskQueue(ABC):
    @abstractmethod
    def peek(self) -> Task | None:
        """Return the next task without removing it from the queue."""

    @abstractmethod
    def take(self) -> Task | None:
        """Remove and return the next task."""

    @abstractmethod
    def size(self) -> int: ...


class DequeTaskQueue(TaskQueue):
    def __init__(self, tasks: list[Task]) -> None:
        self._tasks = deque(tasks)

    def peek(self) -> Task | None:
        return self._tasks[0] if self._tasks else None

    def take(self) -> Task | None:
        return self._tasks.popleft() if self._tasks else None

    def size(self) -> int:
        return len(self._tasks)


class LeasedTaskQueue(TaskQueue):
    def __init__(self, tasks: list[Task]) -> None:
        self._pending = deque(tasks)

    def peek(self) -> Task | None:
        return self._pending.popleft() if self._pending else None

    def take(self) -> Task | None:
        return self._pending.popleft() if self._pending else None

    def size(self) -> int:
        return len(self._pending)


def next_task_id(queue: TaskQueue) -> str | None:
    task = queue.peek()
    return task.task_id if task else None
