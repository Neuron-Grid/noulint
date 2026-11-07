from dataclasses import dataclass

SYMBOLS = frozenset("+-*/()")


@dataclass(frozen=True)
class Token:
    kind: str
    text: str


def tokenize(source: str) -> tuple[Token, ...]:
    tokens: list[Token] = []
    position = 0
    while position < len(source):
        end = position
        while end < len(source) and (source[end].isdigit() or source[end] == "."):
            end += 1
        if end > position:
            tokens.append(Token("number", source[position:end]))
            position = end
            continue
        if source[position] in SYMBOLS:
            tokens.append(Token("symbol", source[position]))
        position += 1
    return tuple(tokens)
