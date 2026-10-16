from abc import ABC, abstractmethod


class MessageSink(ABC):
    @abstractmethod
    def send(self, recipient: str, text: str) -> None:
        """Deliver text to the recipient. Any non-empty text is accepted."""


class EmailSink(MessageSink):
    def __init__(self) -> None:
        self.sent: list[str] = []

    def send(self, recipient: str, text: str) -> None:
        self.sent.append(f"{recipient}: {text}")


class SmsSink(MessageSink):
    def __init__(self) -> None:
        self.sent: list[str] = []

    def send(self, recipient: str, text: str) -> None:
        if len(text) > 160:
            raise ValueError("SMS text must be at most 160 characters.")
        if not text.isascii():
            raise ValueError("SMS text must be plain ASCII.")
        self.sent.append(f"{recipient}: {text}")


def notify_all(sink: MessageSink, recipients: list[str], text: str) -> None:
    for recipient in recipients:
        sink.send(recipient, text)
