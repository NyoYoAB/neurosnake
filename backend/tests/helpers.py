"""Shared test helpers (the ``client`` fixture lives in conftest.py)."""

import time
from typing import Any

from fastapi.testclient import TestClient

SECRET = "test-secret-please-ignore"


def guest(client: TestClient, name: str = "Tester") -> str:
    r = client.post("/api/guest", json={"name": name})
    assert r.status_code == 200
    return r.json()["token"]


def profile_after_games(client: TestClient, token: str, games: int, timeout: float = 5.0) -> dict[str, Any]:
    """The player's profile once ``games`` lives are stored. Results are saved in the background after a
    death, so reading right away races the database (slower on PostgreSQL in CI)."""
    deadline = time.monotonic() + timeout
    while True:
        prof = client.get("/api/me", headers={"Authorization": f"Bearer {token}"}).json()
        if prof["games"] >= games or time.monotonic() > deadline:
            return prof
        time.sleep(0.05)
