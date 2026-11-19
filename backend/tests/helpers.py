"""Shared test helpers (the ``client`` fixture lives in conftest.py)."""

from fastapi.testclient import TestClient

SECRET = "test-secret-please-ignore"


def guest(client: TestClient, name: str = "Tester") -> str:
    r = client.post("/api/guest", json={"name": name})
    assert r.status_code == 200
    return r.json()["token"]
