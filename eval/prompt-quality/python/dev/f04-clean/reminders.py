from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class Invoice:
    invoice_id: str
    customer_email: str
    amount_cents: int
    due_date: str


@dataclass(frozen=True)
class Message:
    to: str
    subject: str
    body: str


class Mailer(Protocol):
    def send(self, message: Message) -> None: ...


def reminder_message(invoice: Invoice) -> Message:
    return Message(
        to=invoice.customer_email,
        subject=f"Payment reminder for invoice {invoice.invoice_id}",
        body=(
            f"Invoice {invoice.invoice_id} for {invoice.amount_cents / 100:.2f} "
            f"was due on {invoice.due_date}."
        ),
    )


def send_payment_reminder(mailer: Mailer, invoice: Invoice) -> None:
    mailer.send(reminder_message(invoice))
