from urllib.parse import quote

QueryValue = str | int | bool | list[str]


def _pair(key: str, value: str) -> str:
    return f"{quote(key, safe='')}={quote(value, safe='')}"


def build_query_string(params: dict[str, QueryValue | None]) -> str:
    parts: list[str] = []
    for key in sorted(params):
        value = params[key]
        if value is None:
            continue
        if isinstance(value, list):
            parts.extend(_pair(key, item) for item in value)
        else:
            parts.append(_pair(key, str(value)))
    return "?" + "&".join(parts) if parts else ""
