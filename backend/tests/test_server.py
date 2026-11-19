import json
import os
import time

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.security import clean_name, new_room_code, sign_token, valid_room_code, verify_token
from app.settings import Settings

SECRET = "test-secret-please-ignore"


@pytest.fixture
def client(tmp_path):
    # CI also runs this suite against PostgreSQL (NS_TEST_DATABASE_URL)
    url = os.environ.get("NS_TEST_DATABASE_URL") or f"sqlite+aiosqlite:///{tmp_path / 'test.db'}"
    settings = Settings(secret=SECRET, database_url=url, reconnect_grace_s=2.0)
    with TestClient(create_app(settings)) as c:
        yield c


def guest(client: TestClient, name: str = "Tester") -> str:
    r = client.post("/api/guest", json={"name": name})
    assert r.status_code == 200
    return r.json()["token"]


def recv_until(ws, pred, limit: int = 200):
    for _ in range(limit):
        data = json.loads(ws.receive_text())
        # a client that falls behind receives several messages coalesced into one JSON array
        for msg in data if isinstance(data, list) else [data]:
            if pred(msg):
                return msg
    raise AssertionError("expected message never arrived")


# ---------------- security helpers ----------------
def test_tokens_sign_verify_and_reject_forgery():
    tok = sign_token(SECRET, "0123456789abcdef")
    assert verify_token(SECRET, tok) == "0123456789abcdef"
    assert verify_token("other-secret", tok) is None
    assert verify_token(SECRET, tok[:-2] + "AA") is None
    assert verify_token(SECRET, "garbage") is None
    old = sign_token(SECRET, "0123456789abcdef", now=time.time() - 200 * 86400)
    assert verify_token(SECRET, old) is None


def test_clean_name():
    assert clean_name("  Neo   Viper  ") == "Neo Viper"
    assert clean_name("<script>alert(1)</script>") == "scriptalert1scri"
    assert clean_name("‮evil\u0000") == "evil"
    assert clean_name("") == "Serpent"
    assert len(clean_name("x" * 100)) == 16


def test_room_codes():
    code = new_room_code()
    assert valid_room_code(code)
    assert not valid_room_code("ABC")
    assert not valid_room_code("ABCDE0")  # 0 is not in the alphabet


# ---------------- HTTP ----------------
def test_health_metrics_and_headers(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["ok"]
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
    m = client.get("/metrics").text
    assert "neurosnake_rooms" in m


def test_guest_refresh_keeps_identity(client):
    r = client.post("/api/guest", json={"name": "A"}).json()
    r2 = client.post("/api/guest", json={"token": r["token"]}).json()
    assert r2["guestId"] == r["guestId"]


def test_private_room_requires_session(client):
    assert client.post("/api/rooms").status_code == 401
    tok = guest(client)
    r = client.post("/api/rooms", headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 200
    code = r.json()["code"]
    assert client.get(f"/api/rooms/{code}").json()["players"] == 0
    assert client.get("/api/rooms/ZZZZZZ").status_code == 404


# ---------------- WebSocket ----------------
def test_socket_rejects_bad_hello_and_bad_token(client):
    with client.websocket_connect("/ws") as ws:
        ws.send_text("not json")
        assert json.loads(ws.receive_text())["code"] == "bad_hello"
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": "forged.token"}))
        assert json.loads(ws.receive_text())["code"] == "auth"


def test_socket_rejects_foreign_origin(client):
    from starlette.websockets import WebSocketDisconnect

    with pytest.raises(WebSocketDisconnect) as e:
        with client.websocket_connect("/ws", headers={"origin": "https://evil.example"}) as ws:
            ws.receive_text()
    assert e.value.code == 4003


def test_quick_play_snapshots_input_and_death(client):
    tok = guest(client)
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Neo", "skin": 3, "cls": 0, "mode": "quick"}))
        welcome = json.loads(ws.receive_text())
        assert welcome["t"] == "welcome" and welcome["mode"] == "quick"
        me = welcome["you"]
        first = recv_until(ws, lambda m: m.get("t") == "s")
        assert first.get("full") == 1
        mine = [n for n in first["nw"] if n["id"] == me]
        assert mine and mine[0]["n"] == "Neo" and len(mine[0]["tr"]) >= 4 and mine[0]["c"] == 0
        assert len(first.get("fa", [])) > 10  # food around us
        # subsequent snapshots carry just the head of known snakes
        nxt = recv_until(ws, lambda m: m.get("t") == "s" and any(s[0] == me for s in m["sn"]))
        assert nxt["k"] > first["k"]
        ws.send_text(json.dumps({"t": "in", "a": 1.0, "b": False, "x": True}))
        ab = recv_until(ws, lambda m: m.get("t") == "s" and m.get("ab", [0])[0] > 0)
        assert ab["ab"][1] > 0  # Viper dash running, cooldown started
        ws.send_text(json.dumps({"t": "ping", "c": 123}))
        assert recv_until(ws, lambda m: m.get("t") == "pong")["c"] == 123
        lb = recv_until(ws, lambda m: m.get("t") == "s" and "lb" in m)
        assert lb["tot"] >= 2 and lb["rk"] >= 1
        # invalid messages are ignored (and counted), not fatal
        ws.send_text(json.dumps({"t": "in", "a": "NaN"}))
        ws.send_text(json.dumps({"t": "leave"}))
    # the result was recorded
    time.sleep(0.2)
    prof = client.get("/api/me", headers={"Authorization": f"Bearer {tok}"}).json()
    assert prof["games"] == 1


def test_private_arena_two_players_see_each_other(client):
    t1, t2 = guest(client, "One"), guest(client, "Two")
    code = client.post("/api/rooms", headers={"Authorization": f"Bearer {t1}"}).json()["code"]
    with client.websocket_connect("/ws") as a, client.websocket_connect("/ws") as b:
        a.send_text(json.dumps({"t": "hello", "token": t1, "name": "One", "mode": "private", "code": code, "vw": 4000, "vh": 4000}))
        b.send_text(json.dumps({"t": "hello", "token": t2, "name": "Two", "mode": "private", "code": code.lower(), "vw": 4000, "vh": 4000}))
        wa, wb = json.loads(a.receive_text()), json.loads(b.receive_text())
        assert wa["room"] == wb["room"] == code
        names = set()
        for _ in range(60):
            m = json.loads(a.receive_text())
            for n in m.get("nw", []):
                names.add(n["n"])
            if "Two" in names:
                break
        assert "Two" in names
        assert client.get(f"/api/rooms/{code}").json()["players"] == 2


def test_wrong_private_code(client):
    tok = guest(client)
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "mode": "private", "code": "ABCDEF"}))
        assert json.loads(ws.receive_text())["code"] == "no_room"


def test_reconnect_reattaches_the_same_snake(client):
    tok = guest(client)
    hello = json.dumps({"t": "hello", "token": tok, "name": "Phoenix", "mode": "quick"})
    with client.websocket_connect("/ws") as ws:
        ws.send_text(hello)
        first = json.loads(ws.receive_text())["you"]
    # socket dropped without "leave": the snake waits for us during the grace period
    with client.websocket_connect("/ws") as ws:
        ws.send_text(hello)
        again = json.loads(ws.receive_text())
        assert again["you"] == first
        snap = recv_until(ws, lambda m: m.get("t") == "s")
        assert snap.get("full") == 1


def test_oversized_message_closes(client):
    tok = guest(client)
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok}))
        ws.receive_text()
        ws.send_text("x" * 5000)
        msg = recv_until(ws, lambda m: m.get("t") == "error")
        assert msg["code"] == "too_big"


def test_static_frontend_with_cache_headers(tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>t</title>")
    (tmp_path / "assets" / "app-abc123.js").write_text("console.log(1)")
    settings = Settings(secret=SECRET, database_url=f"sqlite+aiosqlite:///{tmp_path / 'x.db'}", static_dir=str(tmp_path))
    with TestClient(create_app(settings)) as c:
        r = c.get("/")
        assert r.status_code == 200 and r.headers["cache-control"] == "no-cache"
        assert "font-src 'self' data:" in r.headers["content-security-policy"]
        assert "unsafe-eval" not in r.headers["content-security-policy"]
        r = c.get("/assets/app-abc123.js")
        assert "immutable" in r.headers["cache-control"]
        assert c.get("/api/health").json()["ok"]


def test_upgrade_offer_and_pick_over_the_socket(client):
    tok = guest(client, "Evo")
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Evo", "mode": "quick"}))
        assert json.loads(ws.receive_text())["t"] == "welcome"
        recv_until(ws, lambda m: m.get("t") == "s")
        # feed our serpent past the Hunter threshold on the server
        room = next(iter(client.app.state.ns.rooms.rooms.values()))
        snake = next(p.snake for p in room.players.values() if p.name == "Evo")
        snake.mass = 61  # an atomic write; the next tick evolves it to Hunter
        offered = recv_until(ws, lambda m: m.get("t") == "s" and m.get("of"))
        choice = offered["of"][0]
        ws.send_text(json.dumps({"t": "up", "i": 0}))
        got = recv_until(ws, lambda m: m.get("t") == "s" and m["up"][choice] == 1)
        assert "of" not in got
        ws.send_text(json.dumps({"t": "up", "i": 9}))  # out of range: rejected by validation
        ws.send_text(json.dumps({"t": "leave"}))


def test_storms_mutations_and_ability_events_reach_the_client(client):
    tok = guest(client, "Zap")
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Zap", "cls": 3, "mode": "quick"}))
        me = json.loads(ws.receive_text())["you"]
        recv_until(ws, lambda m: m.get("t") == "s")
        room = next(iter(client.app.state.ns.rooms.rooms.values()))
        snake = next(p.snake for p in room.players.values() if p.name == "Zap")
        # own ability events are forwarded (sound and effects online)
        ws.send_text(json.dumps({"t": "in", "a": 0.0, "x": True}))
        recv_until(ws, lambda m: m.get("t") == "s" and any(e["type"] == "ability" and e["id"] == me for e in m.get("ev", [])))
        # a storm forms on the next tick and is described in every snapshot
        room.world.next_storm_tick = 0
        st = recv_until(ws, lambda m: m.get("t") == "s" and m.get("st"))["st"][0]
        assert len(st) == 6 and st[3] >= 400
        # a held mutation is reported and can be used
        snake.mut_hold = 400
        snake.mut = 1  # Reinforced Scales
        recv_until(ws, lambda m: m.get("t") == "s" and m.get("mu", [-1])[0] == 1)
        ws.send_text(json.dumps({"t": "in", "a": 0.0, "m": True}))
        used = recv_until(ws, lambda m: m.get("t") == "s" and m.get("mu", [0])[2] == 1)
        assert used["mu"][0] == -1
        ws.send_text(json.dumps({"t": "leave"}))


def test_portal_jump_resends_the_whole_body(client):
    from app.sim.terrain import TERRAIN

    tok = guest(client, "Gate")
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Gate", "cls": 2, "mode": "quick"}))
        me = json.loads(ws.receive_text())["you"]
        recv_until(ws, lambda m: m.get("t") == "s")
        room = next(iter(client.app.state.ns.rooms.rooms.values()))
        snake = next(p.snake for p in room.players.values() if p.name == "Gate")
        gate = TERRAIN.portals[0]
        ws.send_text(json.dumps({"t": "in", "a": 0.0}))
        snake.angle = snake.target_angle = 0.0
        snake.trail = [[gate.x - gate.r - 5 - i * 11, gate.y] for i in range(12)]  # atomic swap
        warped = recv_until(ws, lambda m: m.get("t") == "s" and any(e["type"] == "warp" and e["id"] == me for e in m.get("ev", [])))
        # the same snapshot introduces the snake again with its re-laid body
        assert any(n["id"] == me for n in warped.get("nw", []))
        ws.send_text(json.dumps({"t": "leave"}))


def test_apex_is_announced_and_tracked_over_the_socket(client):
    tok = guest(client, "Hunter")
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Hunter", "cls": 2, "mode": "quick"}))
        json.loads(ws.receive_text())
        recv_until(ws, lambda m: m.get("t") == "s")
        room = next(iter(client.app.state.ns.rooms.rooms.values()))
        room.world.next_apex_tick = room.world.tick + 3  # atomic: the Apex comes now
        phases: set[str] = set()

        def seen(m):
            for e in m.get("ev", []):
                if e["type"] == "apex":
                    phases.add(e["phase"])
            return m.get("t") == "s" and "ax" in m and "spawn" in phases

        msg = recv_until(ws, seen)
        assert {"warn", "spawn"} <= phases
        apex_id, _x, _y, left, ticks = msg["ax"]
        assert left == 1 and ticks > 0
        assert room.world.apex is not None and room.world.apex.id == apex_id
        ws.send_text(json.dumps({"t": "leave"}))
