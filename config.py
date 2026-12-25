"""Settings, read from environment variables or a local .env file."""
import os
import re
from dataclasses import dataclass, field

from dotenv import load_dotenv


@dataclass
class Config:
    db_host: str = "127.0.0.1"
    db_port: int = 3306
    db_user: str = "root"
    db_password: str = field(default="", repr=False)
    db_name: str = "secure_chat"

    host: str = "127.0.0.1"
    port: int = 5000
    https: bool = False
    # How many reverse proxies sit in front of the app (0 = none).
    trusted_proxies: int = 0

    # Seconds a dropped connection may take to come back.
    chat_grace: float = 10
    idle_grace: float = 120

    request_ttl: int = 60
    invite_ttl: int = 600

    def __post_init__(self):
        # The name is placed directly in CREATE DATABASE, so keep it plain.
        if not re.fullmatch(r"[A-Za-z0-9_]{1,64}", self.db_name):
            raise ValueError("DB_NAME may only contain letters, digits and underscores")


def from_env() -> Config:
    load_dotenv()
    env = os.environ
    return Config(
        db_host=env.get("DB_HOST", "127.0.0.1"),
        db_port=int(env.get("DB_PORT", 3306)),
        db_user=env.get("DB_USER", "root"),
        db_password=env.get("DB_PASSWORD", ""),
        db_name=env.get("DB_NAME", "secure_chat"),
        host=env.get("HOST", "127.0.0.1"),
        port=int(env.get("PORT", 5000)),
        https=env.get("HTTPS", "0") == "1",
        trusted_proxies=int(env.get("TRUSTED_PROXIES", 0)),
    )
