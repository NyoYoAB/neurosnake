"""Binary snapshots: same content as the JSON ones, delta state kept in step, framing."""

import asyncio
import base64
import json
import math
from pathlib import Path

import pytest

from app.room import Outbox, Room
from app.snapcodec import decode_frames, decode_snapshot, encode_batch, encode_snapshot
from tests.helpers import guest

FIXTURE = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "snapshots.json"


async def _noop(_: object) -> None:
    return None


def _json_snapshots(ticks: int, seed: int = 11) -> list[dict]:
    """JSON snapshots a player sees in a busy room (bots, respawns, boosting, storms, deaths)."""

    async def run() -> list[dict]:
        r = Room("ABCDEF", "quick", 24, 30, 30, seed)
        ob = Outbox(_noop)
        p = r.join("a" * 16, "Me", 0, ob, 1920, 1080)
        out = []
        for i in range(ticks):
            if p.snake is None or not p.snake.alive:
                r.respawn(p, "Me", 0)
            r.set_input(p, (i * 0.05) % 6.28, i % 40 < 10, q=i)
            if i == ticks // 2:
                ob.overflowed = True  # a slow client: everything resyncs from a full snapshot
            r.tick()
            while not ob.q.empty():
                m = json.loads(ob.q.get_nowait())
                out.extend(x for x in (m if isinstance(m, list) else [m]) if x.get("t") == "s")
        return out

    return asyncio.run(run())


def _close(a, b, path: str) -> None:
    """Equal up to the format's quantization (1/8 unit, 1/4096 turn, 0.1 mass)."""
    if isinstance(a, dict):
        assert set(a) == set(b), f"{path}: keys {sorted(a)} != {sorted(b)}"
        for k in a:
            _close(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list):
        assert len(a) == len(b), f"{path}: length {len(a)} != {len(b)}"
        for i, (x, y) in enumerate(zip(a, b, strict=True)):
            _close(x, y, f"{path}[{i}]")
    elif isinstance(a, float) or isinstance(b, float):
        d = abs(a - b)
        if (".sn[" in path and path.endswith("[3]")) or path.endswith(".a"):
            d = min(d, abs(d - 2 * math.pi))  # angles wrap
        assert d <= 0.0625 + 1e-9, f"{path}: {a} vs {b}"
    else:
        assert a == b, f"{path}: {a!r} != {b!r}"


def _sorted_events(m: dict) -> dict:
    # order carries no meaning in these lists, and the binary format sorts or groups them:
    # food by id, eat events apart from the others
    if "ev" in m:
        m = {**m, "ev": sorted(m["ev"], key=lambda e: json.dumps(e, sort_keys=True))}
    for k in ("fa", "fr"):
        if k in m:
            m = {**m, k: sorted(m[k])}
    return m


def test_binary_snapshots_decode_to_the_json_ones():
    snaps = _json_snapshots(700)
    assert len(snaps) > 600
    assert sum(1 for s in snaps if s.get("full")) >= 2  # the join and the forced resync
    assert any(s.get("nw") for s in snaps[1:]) and any(s.get("gone") for s in snaps)
    assert any(e["type"] == "eat" for s in snaps for e in s.get("ev", []))
    enc, dec = {}, {}
    raw_json = raw_bin = 0
    for i, m in enumerate(snaps):
        data = encode_snapshot(m, enc)
        got = decode_snapshot(data, dec)
        _close(_sorted_events(m), _sorted_events(got), f"snap{i}")
        assert enc == dec  # both ends agree on what the client knows
        raw_json += len(json.dumps(m, separators=(",", ":")))
        raw_bin += len(data)
    assert raw_bin < raw_json * 0.5


def test_unknown_baseline_falls_back_to_absolute_heads():
    snaps = _json_snapshots(60)
    m = next(s for s in snaps[1:] if s["sn"])
    got = decode_snapshot(encode_snapshot(m, {}), {})  # neither side has a baseline
    _close(_sorted_events(m), _sorted_events(got), "snap")


def test_batch_frames_and_mixed_outbox_order():
    a, b = bytes([1, 0, 5, 0, 0, 0, 0, 0, 0]) + b"{}", bytes([1, 0, 6, 0, 0, 0, 0, 0, 0]) + b"{}"
    assert decode_frames(encode_batch([a, b])) == [a, b]
    assert decode_frames(a) == [a]

    sent: list[object] = []

    async def text(m: str) -> None:
        sent.append(m)

    async def binary(m: bytes) -> None:
        sent.append(m)

    async def run() -> None:
        ob = Outbox(text, binary)
        for m in (a, b, '{"t":"pong"}', '{"t":"award"}', a):
            ob.push(m)
        task = asyncio.create_task(ob.run())
        await asyncio.sleep(0.01)
        task.cancel()

    asyncio.run(run())
    # one frame per run of the same kind, in order
    assert sent == [encode_batch([a, b]), '[{"t":"pong"},{"t":"award"}]', a]


def test_binary_snapshots_over_the_socket(client):
    tok = guest(client, "Packed")
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Packed", "skin": 0, "cls": 2, "mode": "quick", "bin": 1}))
        welcome = json.loads(ws.receive_text())  # control messages stay JSON
        me = welcome["you"]
        base: dict = {}
        seen = []
        while len(seen) < 6:
            msg = ws.receive()
            if msg.get("bytes") is None:
                continue
            for frame in decode_frames(msg["bytes"]):
                seen.append(decode_snapshot(frame, base))
        assert seen[0].get("full") == 1 and any(n["id"] == me and n["n"] == "Packed" for n in seen[0]["nw"])
        assert all(s["you"] == me for s in seen)
        assert any(row[0] == me for s in seen[1:] for row in s["sn"])
        ws.send_text(json.dumps({"t": "ping", "c": 7}))
        for _ in range(100):
            msg = ws.receive()
            if msg.get("text") and json.loads(msg["text"]).get("t") == "pong":
                break
        else:
            pytest.fail("no pong")
        ws.send_text(json.dumps({"t": "leave"}))


def test_shared_fixture_is_current():
    """shared/fixtures/snapshots.json lets the browser decoder be tested on the same bytes."""
    snaps = _json_snapshots(120, seed=5)[:40]
    enc: dict = {}
    frames = [encode_snapshot(m, enc) for m in snaps]
    dec: dict = {}
    want = {"bin": base64.b64encode(encode_batch(frames)).decode(), "expected": [decode_snapshot(f, dec) for f in frames]}
    if not FIXTURE.exists():  # the first run writes it: commit it
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(json.dumps(want, separators=(",", ":")) + "\n", encoding="utf-8")
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == want, "regenerate: delete the fixture and rerun this test"
