import json
import urllib.request
from dataclasses import dataclass

ALLOWED_COUNTRIES = {"DE", "FR", "JP", "US"}


@dataclass(frozen=True)
class Signup:
    email: str
    age: int
    country: str


def accept_signups(rows: list[Signup]) -> list[Signup]:
    accepted = []
    for row in rows:
        problems = [
            name
            for name, ok in (
                ("email", "@" in row.email),
                ("age", row.age >= 16),
                ("country", row.country in ALLOWED_COUNTRIES),
            )
            if not ok
        ]
        if not problems:
            accepted.append(row)
            continue
        with open("rejected-signups.csv", "a", encoding="utf-8") as rejected:
            rejected.write(f"{row.email},{'|'.join(problems)}\n")
        body = json.dumps({"email": row.email, "problems": problems}).encode()
        urllib.request.urlopen(
            urllib.request.Request("https://alerts.internal.example/hooks/signups", data=body)
        )
    print(f"accepted {len(accepted)} of {len(rows)}")
    return accepted
