from dataclasses import dataclass
from typing import Literal


@dataclass(frozen=True)
class Port:
    value: int


@dataclass(frozen=True)
class PortError:
    reason: Literal["not-a-number", "out-of-range"]
    text: str


def parse_port(text: str) -> Port | PortError:
    stripped = text.strip()
    if not stripped.isdigit():
        return PortError("not-a-number", text)
    value = int(stripped)
    if not 1 <= value <= 65535:
        return PortError("out-of-range", text)
    return Port(value)


def listen_address(host: str, port_text: str) -> str | PortError:
    parsed = parse_port(port_text)
    return f"{host}:{parsed.value}" if isinstance(parsed, Port) else parsed
