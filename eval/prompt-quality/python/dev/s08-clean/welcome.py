from dataclasses import dataclass
from typing import Literal

GREETING = {"en": "Welcome", "de": "Willkommen", "ja": "ようこそ"}


@dataclass(frozen=True)
class Recipient:
    display_name: str
    locale: Literal["en", "de", "ja"]
    plan: Literal["free", "pro"]


def welcome_message(recipient: Recipient) -> str:
    plan_note = " Your Pro features are active." if recipient.plan == "pro" else ""
    return f"{GREETING[recipient.locale]}, {recipient.display_name}!{plan_note}"
