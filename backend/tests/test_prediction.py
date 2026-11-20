"""The input ack (`iq`) that lets the client draw its own serpent ahead of the server."""

import asyncio
import json

from app.room import Outbox, Room
from tests.helpers import guest
from tests.test_server import recv_until


async def _noop(_: str) -> None:
    return None


def _snaps(ob: Outbox) -> list[dict]:
    out = []
    while not ob.q.empty():
        m = json.loads(ob.q.get_nowait())
        out.extend(m if isinstance(m, list) else [m])
    return [m for m in out if m.get("t") == "s"]


def test_input_ack_follows_the_client_clock():
    async def run() -> None:
        r = Room("ABCDEF", "quick", 24, 30, 30, 11)
        ob = Outbox(_noop)
        p = r.join("a" * 16, "Me", 0, ob, 1200, 900)
        r.tick()
        assert all("iq" not in m for m in _snaps(ob))  # no numbered input yet

        # input 100 steers from the next tick on; while the client sends nothing new, its clock
        # keeps going one tick per tick, and so does the ack
        r.set_input(p, 1.0, False, q=100)
        a0 = p.snake.angle
        for _ in range(3):
            r.tick()
        assert [m["iq"] for m in _snaps(ob)] == [100, 101, 102]
        assert p.snake.angle != a0

        r.set_input(p, 1.0, False, q=50)  # older than what we have: ignored
        r.tick()
        assert [m["iq"] for m in _snaps(ob)] == [103]
        # several inputs between two ticks: the last one wins
        r.set_input(p, 1.1, False, q=107)
        r.set_input(p, 1.2, False, q=108)
        r.tick()
        assert [m["iq"] for m in _snaps(ob)] == [108]

        # a new life starts without an ack until the client numbers an input again
        r.world.kill_snake(p.snake, None, "wall")
        r.tick()
        _snaps(ob)
        r.respawn(p, "Me", 0)
        r.tick()
        assert all("iq" not in m for m in _snaps(ob))
        r.set_input(p, 0.0, False, q=5)
        r.tick()
        assert [m["iq"] for m in _snaps(ob)] == [5]

        # so does a new connection (the client's clock restarts with it)
        ob2 = Outbox(_noop)
        r.join("a" * 16, "Me", 0, ob2, 1200, 900)
        r.tick()
        assert all("iq" not in m for m in _snaps(ob2))

    asyncio.run(run())


def test_numbered_input_over_the_socket(client):
    tok = guest(client, "Ahead")
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Ahead", "skin": 0, "cls": 2, "mode": "quick"}))
        me = json.loads(ws.receive_text())["you"]
        recv_until(ws, lambda m: m.get("t") == "s" and any(s[0] == me for s in m["sn"]))
        ws.send_text(json.dumps({"t": "in", "a": 0.5, "b": False, "q": -1}))  # invalid: ignored
        ws.send_text(json.dumps({"t": "in", "a": 0.5, "b": False, "q": 40}))
        first = recv_until(ws, lambda m: m.get("t") == "s" and "iq" in m)
        assert first["iq"] >= 40
        later = recv_until(ws, lambda m: m.get("t") == "s" and m["k"] >= first["k"] + 3)
        assert later["iq"] - first["iq"] == later["k"] - first["k"]
        ws.send_text(json.dumps({"t": "leave"}))
