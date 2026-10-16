import json
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Profile:
    name: str
    email: str


@dataclass(frozen=True)
class Loaded:
    profile: Profile


@dataclass(frozen=True)
class Invalid:
    problem: str


@dataclass(frozen=True)
class Unavailable:
    problem: str


ProfileLoad = Loaded | Invalid | Unavailable


def read_profile_file(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def parse_profile(text: str) -> ProfileLoad:
    try:
        value = json.loads(text)
    except json.JSONDecodeError as error:
        return Invalid(str(error))
    if not isinstance(value, dict):
        return Invalid("not an object")
    name, email = value.get("name"), value.get("email")
    if isinstance(name, str) and isinstance(email, str):
        return Loaded(Profile(name, email))
    return Invalid("name and email must be strings")


def load_profile(path: Path) -> ProfileLoad:
    try:
        text = read_profile_file(path)
    except OSError as error:
        return Unavailable(str(error))
    return parse_profile(text)
