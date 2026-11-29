"""Load test: N simulated players connect to a running server, steer randomly and boost.

    python loadtest.py --url http://127.0.0.1:8000 --players 60 --seconds 30 [--binary]

Reports snapshots received per client, payload sizes, and the server's own tick time (/metrics).
``--binary`` asks for binary snapshots like the browser does. Payload sizes are as received
(after the WebSocket's own decompression); ``deflated`` estimates the bytes on the wire with a
per-connection deflate stream, as permessage-deflate sends them.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import statistics
import time
import urllib.request
import zlib

import websockets

from app.snapcodec import decode_frames, decode_snapshot


def http_json(url: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"}, method="POST" if data else "GET")
    with urllib.request.urlopen(req, timeout=5) as r:  # noqa: S310 - operator-supplied URL
        return json.loads(r.read())


async def player(i: int, base: str, seconds: float, stats: dict, binary: bool) -> None:
    token = (await asyncio.to_thread(http_json, f"{base}/api/guest", {"name": f"load{i}"}))["token"]
    ws_url = base.replace("http", "ws", 1) + "/ws"
    async with websockets.connect(ws_url, origin=None, max_size=2**22) as ws:
        hello = {"t": "hello", "token": token, "name": f"Load{i}", "skin": i % 10}
        if binary:
            hello["bin"] = 1
        await ws.send(json.dumps(hello))
        known: dict = {}
        wire = zlib.compressobj(6, zlib.DEFLATED, -15)
        end = time.monotonic() + seconds
        angle = random.uniform(-3, 3)
        last_in = 0.0
        while time.monotonic() < end:
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=1)
            except TimeoutError:
                stats["stalls"] += 1
                continue
            payload = raw if isinstance(raw, bytes) else raw.encode()
            stats["bytes"].append(len(payload))
            stats["deflated"] += len(wire.compress(payload) + wire.flush(zlib.Z_SYNC_FLUSH)) - 4
            if isinstance(raw, bytes):
                parsed = [decode_snapshot(f, known) for f in decode_frames(raw)]
            else:
                parsed = json.loads(raw)
            for m in parsed if isinstance(parsed, list) else [parsed]:
                handle = m.get("t") == "s"
                if not handle:
                    continue
                stats["snaps"] += 1
                if m.get("dead"):
                    stats["deaths"] += 1
                    await ws.send(json.dumps({"t": "spawn", "name": f"Load{i}", "skin": i % 10}))
            now = time.monotonic()
            if now - last_in > 0.1:
                angle += random.uniform(-0.6, 0.6)
                await ws.send(json.dumps({"t": "in", "a": round(angle % 6.28 - 3.14, 3), "b": random.random() < 0.15}))
                last_in = now
        await ws.send(json.dumps({"t": "leave"}))


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--players", type=int, default=40)
    ap.add_argument("--seconds", type=float, default=20)
    ap.add_argument("--binary", action="store_true", help="binary snapshots, as the browser asks for")
    a = ap.parse_args()
    stats = {"snaps": 0, "deaths": 0, "stalls": 0, "bytes": [], "deflated": 0}
    t0 = time.monotonic()
    results = await asyncio.gather(*(player(i, a.url, a.seconds, stats, a.binary) for i in range(a.players)), return_exceptions=True)
    elapsed = time.monotonic() - t0
    errors = [r for r in results if isinstance(r, Exception)]
    metrics = urllib.request.urlopen(f"{a.url}/metrics", timeout=5).read().decode()  # noqa: S310
    ticks = [float(line.split()[-1]) for line in metrics.splitlines() if line.startswith("neurosnake_tick_ms")]
    b = stats["bytes"]
    print(
        json.dumps(
            {
                "players": a.players,
                "errors": [repr(e) for e in errors[:5]],
                "snapshots_per_client_per_s": round(stats["snaps"] / max(1, a.players - len(errors)) / elapsed, 1),
                "median_msg_bytes": int(statistics.median(b)) if b else 0,
                "p95_msg_bytes": int(sorted(b)[int(len(b) * 0.95)]) if b else 0,
                "format": "binary" if a.binary else "json",
                "kbit_per_client": round(sum(b) * 8 / 1000 / elapsed / max(1, a.players - len(errors)), 1),
                "kbit_per_client_deflated": round(stats["deflated"] * 8 / 1000 / elapsed / max(1, a.players - len(errors)), 1),
                "deaths": stats["deaths"],
                "stalls": stats["stalls"],
                "room_tick_ms": ticks,
            },
            indent=1,
        )
    )


if __name__ == "__main__":
    asyncio.run(main())
