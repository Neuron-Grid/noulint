from dataclasses import dataclass


@dataclass(frozen=True)
class Hello:
    version: int


@dataclass(frozen=True)
class Data:
    payload: bytes


@dataclass(frozen=True)
class Close:
    code: int


@dataclass(frozen=True)
class InvalidFrame:
    raw: bytes


Frame = Hello | Data | Close | InvalidFrame


def decode_frame(raw: bytes) -> Frame:
    """Decode a protocol version 1 frame: one type byte followed by the payload."""
    if not raw:
        return InvalidFrame(raw)
    first = raw[1] if len(raw) > 1 else 0
    match raw[0]:
        case 0x01:
            return Hello(first)
        case 0x02:
            return Data(raw[1:])
        case 0x03:
            return Close(first)
        case _:
            return InvalidFrame(raw)


def encode_close(code: int) -> bytes:
    return bytes([0x03, code & 0xFF])
