import asyncio
import json

import app.db as dbmod
from tests.helpers import guest
from tests.test_accounts import auth, register, uname
from tests.test_server import recv_until


def account(client, name=None):
    tok = guest(client, "F")
    username = name or uname()
    r = register(client, tok, username)
    assert r.status_code == 200, r.text
    return r.json()["token"], username


def lists(client, tok):
    r = client.get("/api/friends", headers=auth(tok))
    assert r.status_code == 200, r.text
    d = r.json()
    return {k: [e["username"] for e in v] for k, v in d.items()}, d


def post(client, tok, what, username):
    return client.post(f"/api/friends/{what}", json={"username": username}, headers=auth(tok))


def test_friend_requests_accept_decline_and_remove(client):
    a, an = account(client)
    b, bn = account(client)
    c, cn = account(client)
    g = guest(client, "Guesty")
    assert client.get("/api/friends", headers=auth(g)).status_code == 403  # accounts only
    assert client.get("/api/friends").status_code == 401

    assert post(client, a, "request", bn.upper()).json() == {"result": "sent"}  # usernames ignore case
    assert lists(client, a)[0] == {"friends": [], "incoming": [], "outgoing": [bn]}
    assert lists(client, b)[0] == {"friends": [], "incoming": [an], "outgoing": []}
    assert post(client, a, "request", bn).status_code == 409  # already waiting
    assert post(client, a, "accept", bn).status_code == 404  # you cannot accept your own request
    assert post(client, b, "accept", an).json() == {"ok": True}
    assert lists(client, a)[0]["friends"] == [bn] and lists(client, b)[0]["friends"] == [an]
    assert post(client, a, "request", bn).status_code == 409  # already friends

    # asking someone who already asked you is a yes
    assert post(client, c, "request", bn).json() == {"result": "sent"}
    assert post(client, b, "request", cn).json() == {"result": "accepted"}
    assert sorted(lists(client, b)[0]["friends"]) == sorted([an, cn])

    assert post(client, a, "request", "nobody-" + uname()[:6]).status_code == 404
    assert post(client, a, "request", an).status_code == 422

    # remove works for friends, incoming (decline) and outgoing (cancel), on both sides at once
    assert post(client, a, "remove", bn).json() == {"ok": True}
    assert lists(client, a)[0]["friends"] == [] and an not in lists(client, b)[0]["friends"]
    post(client, c, "request", an)
    assert post(client, a, "remove", cn).json() == {"ok": True}
    assert lists(client, c)[0]["outgoing"] == []
    assert post(client, a, "remove", cn).status_code == 404


def test_pending_requests_are_capped(client, monkeypatch):
    monkeypatch.setattr(dbmod, "MAX_PENDING_OUT", 1)
    a, _ = account(client)
    _, bn = account(client)
    _, cn = account(client)
    assert post(client, a, "request", bn).status_code == 200
    r = post(client, a, "request", cn)
    assert r.status_code == 409 and "full" in r.json()["detail"]


def test_accepting_requests_cannot_exceed_friend_capacity(client, monkeypatch):
    monkeypatch.setattr(dbmod, "MAX_FRIENDS", 1)
    a, an = account(client)
    b, bn = account(client)
    c, cn = account(client)
    assert post(client, b, "request", an).status_code == 200
    assert post(client, c, "request", an).status_code == 200
    assert post(client, a, "accept", bn).status_code == 200
    assert post(client, a, "accept", cn).status_code == 409
    # Reciprocal requests also auto-accept; they must honor the same limit.
    assert post(client, a, "request", cn).status_code == 409
    assert lists(client, a)[0]["friends"] == [bn]


def test_friends_see_where_you_play_and_can_join_you(client):
    a, an = account(client)
    b, bn = account(client)
    c, _ = account(client)
    post(client, a, "request", bn)
    post(client, b, "accept", an)
    post(client, c, "request", bn)  # only pending: must not see where B plays
    assert lists(client, a)[1]["friends"][0]["presence"] is None

    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": b, "name": "Bee", "mode": "quick"}))
        welcome = json.loads(ws.receive_text())
        recv_until(ws, lambda m: m.get("t") == "s")
        presence = lists(client, a)[1]["friends"][0]["presence"]
        assert presence == {"mode": "quick", "code": welcome["room"]}
        assert "presence" not in lists(client, c)[1]["outgoing"][0]
        # following a friend into their Quick Play arena by its code
        with client.websocket_connect("/ws") as ws2:
            ws2.send_text(json.dumps({"t": "hello", "token": a, "name": "Ay", "mode": "quick", "code": presence["code"]}))
            assert json.loads(ws2.receive_text())["room"] == welcome["room"]
            ws2.send_text(json.dumps({"t": "leave"}))
        ws.send_text(json.dumps({"t": "leave"}))


def test_quick_play_code_picks_that_arena_over_the_busiest(monkeypatch):
    from app.room import Player, Room
    from app.rooms import RoomManager
    from app.settings import Settings

    async def go():
        rooms = RoomManager(Settings(secret="x"))
        busy, quiet = rooms._create("quick"), rooms._create("quick")
        monkeypatch.setattr(Room, "humans", property(lambda self: 5 if self is busy else 1))
        try:
            assert rooms.find_for("g1", "quick", None) is busy  # normally the busiest arena
            assert rooms.find_for("g1", "quick", quiet.code) is quiet  # following a friend
            assert rooms.find_for("g1", "quick", "NOSUCH") is busy  # stale code: normal matchmaking
            # A reconnecting player explicitly following a friend must not be sent back
            # to their current arena merely because it still owns their identity.
            busy.players["g1"] = Player(guest_id="g1", name="Player", skin=0)
            assert rooms.find_for("g1", "quick", quiet.code) is quiet
            rooms.leave_other_rooms("g1", quiet)
            assert "g1" not in busy.players
        finally:
            await rooms.shutdown()

    asyncio.run(go())
