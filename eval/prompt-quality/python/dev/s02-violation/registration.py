import hashlib
import re

EMAIL = re.compile(r"^[^@\s]+@[^@\s]+$")


def register_user(
    form: dict[str, str],
    database: dict[str, str],
    outbox: list[dict[str, str]],
    stats: dict[str, int],
) -> str:
    email = form.get("email", "").strip().lower()
    password = form.get("password", "")
    if not EMAIL.match(email) or len(password) < 10:
        return "<p class='error'>Invalid email or password.</p>"
    if email in database:
        return "<p class='error'>Already registered.</p>"
    database[email] = hashlib.sha256(f"{email}:{password}".encode()).hexdigest()
    outbox.append(
        {
            "to": email,
            "subject": "Welcome aboard",
            "body": f"Hello {email.split('@')[0]}, thanks for joining. Confirm within 7 days.",
        }
    )
    domain = email.split("@")[1]
    stats["total"] = stats.get("total", 0) + 1
    stats[f"domain:{domain}"] = stats.get(f"domain:{domain}", 0) + 1
    return f"<h1>Welcome!</h1><p>We sent a confirmation to {email}.</p>"
