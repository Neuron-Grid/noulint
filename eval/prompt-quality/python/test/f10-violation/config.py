import json
from pathlib import Path


def load_config(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def timeout_seconds(config: dict) -> int:
    return int(config.get("timeout_seconds", 30))


def endpoint(config: dict) -> str:
    return str(config.get("endpoint", "https://api.example.com"))


def client_settings(path: Path) -> tuple[int, str]:
    config = load_config(path)
    return timeout_seconds(config), endpoint(config)
