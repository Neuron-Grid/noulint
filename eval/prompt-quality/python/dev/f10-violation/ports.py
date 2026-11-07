last_parse_error = ""


def parse_port(text: str) -> int:
    global last_parse_error
    last_parse_error = ""
    try:
        value = int(text.strip())
    except ValueError:
        last_parse_error = f"not a number: {text}"
        return -1
    if not 1 <= value <= 65535:
        last_parse_error = f"out of range: {value}"
        return 0
    return value


def listen_address(host: str, port_text: str) -> str:
    port = parse_port(port_text)
    return f"{host}:{port}" if port > 0 else f"{host}:8080"
