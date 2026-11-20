"""Runtime configuration from environment variables (prefix ``NS_``)."""

from __future__ import annotations

import logging
import secrets
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict

log = logging.getLogger("neurosnake")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="NS_", env_file=".env", extra="ignore")

    env: str = "development"
    #: HMAC key for guest tokens. Required in production; a random one is generated in development.
    secret: str = ""
    database_url: str = "sqlite+aiosqlite:///./neurosnake.db"
    #: optional; enables cross-instance room code lookup in a later phase
    redis_url: str = ""
    #: comma-separated list of browser origins allowed to open game sockets ("*" disables the check)
    allowed_origins: str = "http://localhost:5420,http://127.0.0.1:5420,http://localhost:5421,http://127.0.0.1:5421,capacitor://localhost,ionic://localhost,https://localhost"
    #: directory with the built frontend (served at / when present)
    static_dir: str = ""

    quick_room_humans: int = 24
    quick_room_snakes: int = 20
    private_room_humans: int = 12
    private_room_bots: int = 8
    max_rooms: int = 50
    reconnect_grace_s: float = 15.0
    max_conns_per_ip: int = 8
    #: guest identities one IP may create per minute
    guests_per_ip_per_min: int = 10
    #: trust X-Forwarded-For (only behind your own reverse proxy)
    trust_proxy: bool = False
    #: seconds an empty private room stays open
    private_room_ttl_s: float = 120.0
    #: bearer token Prometheus must send to read /metrics. Unset: open in development, disabled (404) in production.
    metrics_token: str = ""

    @property
    def origins(self) -> set[str]:
        return {o.strip() for o in self.allowed_origins.split(",") if o.strip()}

    @property
    def is_production(self) -> bool:
        return self.env.lower() in ("prod", "production")


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    if not s.secret:
        if s.is_production:
            raise RuntimeError("NS_SECRET must be set in production")
        s.secret = secrets.token_urlsafe(32)
        log.warning("NS_SECRET not set: using a random development secret (guest tokens reset on restart)")
    return s
