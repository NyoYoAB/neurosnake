"""Accounts: register from a guest, sign in elsewhere, password rules, brute-force limits, session revocation."""

import json
import secrets
import time

from fastapi.testclient import TestClient

from app.security import check_password, hash_password, password_problem, sign_token, valid_username
from tests.helpers import SECRET, guest


def uname() -> str:
    # unique per run: CI also runs this suite against a shared PostgreSQL database
    return "u" + secrets.token_hex(5)


def auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def register(c: TestClient, token: str, username: str, password: str = "hunter2-long"):
    return c.post("/api/account/register", json={"username": username, "password": password}, headers=auth(token))


def test_password_hashing_and_rules():
    h = hash_password("correct horse")
    assert h.startswith("scrypt$") and "correct horse" not in h
    assert h != hash_password("correct horse")  # salted
    assert check_password("correct horse", h) and not check_password("Correct horse", h)
    assert not check_password("x", "not-a-hash")
    assert valid_username("Viper_9") and not valid_username("ab") and not valid_username("no spaces") and not valid_username("x" * 17)
    assert password_problem("short", "u") and password_problem("Viperking", "viperking") and password_problem("x" * 129, "u")
    assert password_problem("a-fine-passphrase", "viper") is None


def test_register_keeps_the_guest_and_signs_in_elsewhere(client):
    tok = guest(client, "Keeper")
    gid = client.post("/api/guest", json={"token": tok}).json()["guestId"]
    name = uname()
    r = register(client, tok, name)
    assert r.status_code == 200, r.text
    assert r.json()["guestId"] == gid  # same identity: stats and history stay
    me = client.get("/api/me", headers=auth(tok)).json()
    assert me["account"] == name

    # another device: sign in (case-insensitive username) and get the same identity
    r = client.post("/api/account/login", json={"username": name.upper(), "password": "hunter2-long"})
    assert r.status_code == 200
    assert r.json()["guestId"] == gid and r.json()["username"] == name
    assert client.get("/api/me", headers=auth(r.json()["token"])).json()["account"] == name

    # a guest without an account
    assert client.get("/api/me", headers=auth(guest(client))).json()["account"] is None


def test_register_conflicts_and_validation(client):
    name = uname()
    a, b = guest(client), guest(client)
    assert register(client, a, name).status_code == 200
    assert register(client, a, uname()).status_code == 409  # one account per identity
    r = register(client, b, name.upper())
    assert r.status_code == 409 and "taken" in r.json()["detail"]
    assert register(client, b, "x").status_code == 422
    assert register(client, b, uname(), "short").status_code == 422
    n = uname()
    assert register(client, b, n, n).status_code == 422
    assert client.post("/api/account/register", json={"username": uname(), "password": "hunter2-long"}).status_code == 401


def test_wrong_password_is_generic_and_brute_force_is_throttled(client):
    name = uname()
    assert register(client, guest(client), name).status_code == 200
    wrong = client.post("/api/account/login", json={"username": name, "password": "nope-nope-nope"})
    missing = client.post("/api/account/login", json={"username": uname(), "password": "nope-nope-nope"})
    assert wrong.status_code == missing.status_code == 401
    assert wrong.json()["detail"] == missing.json()["detail"]  # does not reveal which usernames exist
    for _ in range(4):
        client.post("/api/account/login", json={"username": name, "password": "nope-nope-nope"})
    # five failures: even the right password waits now
    r = client.post("/api/account/login", json={"username": name, "password": "hunter2-long"})
    assert r.status_code == 429


def test_password_change_revokes_other_sessions(client):
    tok = guest(client)
    name = uname()
    gid = register(client, tok, name).json()["guestId"]
    older = sign_token(SECRET, gid, time.time() - 30)  # a session on another device
    assert client.get("/api/me", headers=auth(older)).status_code == 200

    bad = client.post("/api/account/password", json={"current": "wrong-wrong", "new": "brand-new-pass"}, headers=auth(tok))
    assert bad.status_code == 401
    r = client.post("/api/account/password", json={"current": "hunter2-long", "new": "brand-new-pass"}, headers=auth(tok))
    assert r.status_code == 200
    fresh = r.json()["token"]

    assert client.get("/api/me", headers=auth(older)).status_code == 401
    assert client.get("/api/me", headers=auth(fresh)).json()["account"] == name
    # a revoked token cannot renew itself into the account either
    assert client.post("/api/guest", json={"token": older}).json()["guestId"] != gid
    # nor join a game
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": older, "name": "Old", "mode": "quick"}))
        msg = json.loads(ws.receive_text())
        assert msg["t"] == "error" and msg["code"] == "auth"

    assert client.post("/api/account/login", json={"username": name, "password": "hunter2-long"}).status_code == 401
    assert client.post("/api/account/login", json={"username": name, "password": "brand-new-pass"}).status_code == 200


def test_password_change_revokes_same_second_tokens_and_keeps_new_sessions(client, monkeypatch):
    # Freeze issuance time so old and new tokens would share the same second without a cutoff.
    fixed = int(time.time())
    with monkeypatch.context() as m:
        m.setattr("app.main.time.time", lambda: fixed)
        tok = guest(client)
        name = uname()
        gid = register(client, tok, name).json()["guestId"]
        other_device = sign_token(SECRET, gid, fixed)
        assert client.get("/api/me", headers=auth(other_device)).status_code == 200

        changed = client.post(
            "/api/account/password",
            json={"current": "hunter2-long", "new": "new-secret-pass"},
            headers=auth(tok),
        )
        assert changed.status_code == 200, changed.text
        assert client.get("/api/me", headers=auth(other_device)).status_code == 401

        fresh = changed.json()["token"]
        assert client.get("/api/me", headers=auth(fresh)).status_code == 200
        renewed = client.post("/api/guest", json={"token": fresh}).json()["token"]
        assert client.get("/api/me", headers=auth(renewed)).status_code == 200

        signed_in = client.post("/api/account/login", json={"username": name, "password": "new-secret-pass"})
        assert signed_in.status_code == 200
        assert client.get("/api/me", headers=auth(signed_in.json()["token"])).status_code == 200
