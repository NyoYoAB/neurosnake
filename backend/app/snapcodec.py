"""Binary snapshot format (clients that send ``bin: 1`` in their hello).

A snapshot is the same message as the JSON one (see ``Room._send_snapshot``), with the bulky,
every-tick parts packed: serpent heads as changes from what this client last received, trails
as small steps, food and eat events as fixed fields. The rare fields stay a JSON object at the
end. Decoded, it equals the JSON snapshot up to the quantization below.

Frame types (first byte): ``1`` one snapshot, ``2`` several frames, each prefixed by its length.

Snapshot layout, little-endian; ``u`` = unsigned LEB128 varint, ``s`` = zigzag varint,
``h`` = int16, ``c`` = 24-bit colour::

    u8 type=1 | u8 flags (1: full resync) | u tick
    new serpents: u n, then per serpent: u id | u len + utf-8 name | u skin | u8 bot | u class
        | u kills | u8 flags | u angle | u mass | h prevX | h prevY | u points | h x0 | h y0
        | (s dx | s dy) per further point
    heads:   u n, then per serpent: s id - previous id | u8 flags (128: absolute) |
             absolute: h x | h y | u angle | u mass;  else: s dx | s dy | s dangle | s dmass
    gone:    u n, u id each
    food in: u n, then per food, by id: u id - previous id | h x | h y | u r*10 | u value
             | c colour | s age | u8 kind
    food out: u n, then by id: u id - previous id
    eats:    u n, then per event: u serpent | u food | h x | h y | u value | c colour
    the remaining fields as a JSON object (utf-8) up to the end of the frame

Positions are in 1/8 world units, angles in 1/4096 turns, mass in tenths.
"""

from __future__ import annotations

import json
import math
import struct
from typing import Any

Q = 8
TURN = 4096
ABSOLUTE = 128
SNAPSHOT = 1
BATCH = 2

_h = struct.Struct("<h")
_hh = struct.Struct("<hh")
_TAU = 2 * math.pi

#: per-client baseline: serpent id -> (x, y, angle, mass) as last sent, quantized
Base = dict[int, tuple[int, int, int, int]]

_PACKED = ("t", "k", "full", "sn", "nw", "gone", "fa", "fr")


_PER_RAD = TURN / _TAU


def _clamp(v: int) -> int:
    return -32768 if v < -32768 else 32767 if v > 32767 else v


def _q(v: float) -> int:
    return _clamp(round(v * Q))


def _qa(a: float) -> int:
    return round(a * _PER_RAD) % TURN


def _u(out: bytearray, v: int) -> None:
    while v >= 0x80:
        out.append((v & 0x7F) | 0x80)
        v >>= 7
    out.append(v)


def _s(out: bytearray, v: int) -> None:
    _u(out, -2 * v - 1 if v < 0 else 2 * v)


def _c(out: bytearray, color: int) -> None:
    out += (color & 0xFFFFFF).to_bytes(3, "little")


def encode_snapshot(msg: dict[str, Any], base: Base) -> bytes:
    """Packs a snapshot message; updates ``base`` to what the client will know afterwards."""
    full = bool(msg.get("full"))
    if full:
        base.clear()
    out = bytearray((SNAPSHOT, 1 if full else 0))
    _u(out, msg["k"])

    nw = msg.get("nw", ())
    _u(out, len(nw))
    for n in nw:
        _u(out, n["id"])
        name = n["n"].encode()
        _u(out, len(name))
        out += name
        _u(out, n["sk"])
        out.append(n["bot"])
        _u(out, n["c"])
        _u(out, n["k"])
        out.append(n["f"])
        qa, qm = _qa(n["a"]), round(n["m"] * 10)
        _u(out, qa)
        _u(out, qm)
        out += _hh.pack(_q(n["pv"][0]), _q(n["pv"][1]))
        tr = n["tr"]
        _u(out, len(tr) // 2)
        px, py = _q(tr[0]), _q(tr[1])
        out += _hh.pack(px, py)
        base[n["id"]] = (px, py, qa, qm)
        for i in range(2, len(tr) - 1, 2):
            x, y = _q(tr[i]), _q(tr[i + 1])
            _s(out, x - px)
            _s(out, y - py)
            px, py = x, y

    sn = msg["sn"]
    _u(out, len(sn))
    # the hot loop (every visible serpent, every tick, every client): small varints inline
    append = out.append
    base_get = base.get
    last = 0
    for sid, x, y, a, mass, flags in sn:
        qx, qy, qa, qm = round(x * Q), round(y * Q), round(a * _PER_RAD) % TURN, round(mass * 10)
        d = sid - last
        last = sid
        z = d + d if d >= 0 else -d - d - 1
        if z < 0x80:
            append(z)
        else:
            _u(out, z)
        prev = base_get(sid)
        if prev is None:
            qx, qy = _clamp(qx), _clamp(qy)
            append(flags | ABSOLUTE)
            out += _hh.pack(qx, qy)
            _u(out, qa)
            _u(out, qm)
        else:
            append(flags)
            d = qx - prev[0]
            z = d + d if d >= 0 else -d - d - 1
            if z < 0x80:
                append(z)
            elif z < 0x4000:
                append(z & 0x7F | 0x80)
                append(z >> 7)
            else:
                _u(out, z)
            d = qy - prev[1]
            z = d + d if d >= 0 else -d - d - 1
            if z < 0x80:
                append(z)
            elif z < 0x4000:
                append(z & 0x7F | 0x80)
                append(z >> 7)
            else:
                _u(out, z)
            d = (qa - prev[2] + TURN // 2) % TURN - TURN // 2
            z = d + d if d >= 0 else -d - d - 1
            if z < 0x80:
                append(z)
            elif z < 0x4000:
                append(z & 0x7F | 0x80)
                append(z >> 7)
            else:
                _u(out, z)
            d = qm - prev[3]
            z = d + d if d >= 0 else -d - d - 1
            if z < 0x80:
                append(z)
            elif z < 0x4000:
                append(z & 0x7F | 0x80)
                append(z >> 7)
            else:
                _u(out, z)
        base[sid] = (qx, qy, qa, qm)

    gone = msg.get("gone", ())
    _u(out, len(gone))
    for sid in gone:
        _u(out, sid)
        base.pop(sid, None)

    tick = msg["k"]
    fa = sorted(msg.get("fa", ()))
    _u(out, len(fa))
    last = 0
    for fid, x, y, r, value, color, born, kind in fa:
        _u(out, fid - last)
        last = fid
        out += _hh.pack(_q(x), _q(y))
        _u(out, round(r * 10))
        _u(out, value)
        _c(out, color)
        _s(out, tick - born)
        out.append(kind)

    fr = sorted(msg.get("fr", ()))
    _u(out, len(fr))
    last = 0
    for fid in fr:
        _u(out, fid - last)
        last = fid

    rest = {k: v for k, v in msg.items() if k not in _PACKED}
    ev = rest.pop("ev", ())
    eats = [e for e in ev if e["type"] == "eat"]
    others = [e for e in ev if e["type"] != "eat"]
    _u(out, len(eats))
    for e in eats:
        _u(out, e["id"])
        _u(out, e["foodId"])
        out += _hh.pack(_q(e["x"]), _q(e["y"]))
        _u(out, e["value"])
        _c(out, e["color"])
    if others:
        rest["ev"] = others
    out += json.dumps(rest, separators=(",", ":")).encode()
    return bytes(out)


def encode_batch(frames: list[bytes]) -> bytes:
    out = bytearray((BATCH,))
    for f in frames:
        _u(out, len(f))
        out += f
    return bytes(out)


# ---------------- decoding (the browser has its own; this one is for tests and tools) ----------------


class _Reader:
    def __init__(self, data: bytes) -> None:
        self.d = data
        self.i = 0

    def u8(self) -> int:
        v = self.d[self.i]
        self.i += 1
        return v

    def u(self) -> int:
        v = shift = 0
        while True:
            b = self.u8()
            v |= (b & 0x7F) << shift
            if b < 0x80:
                return v
            shift += 7

    def s(self) -> int:
        v = self.u()
        return -((v + 1) >> 1) if v & 1 else v >> 1

    def h(self) -> int:
        v = _h.unpack_from(self.d, self.i)[0]
        self.i += 2
        return v

    def c(self) -> int:
        v = int.from_bytes(self.d[self.i : self.i + 3], "little")
        self.i += 3
        return v

    def raw(self, n: int) -> bytes:
        v = self.d[self.i : self.i + n]
        self.i += n
        return v


def _angle(qa: int) -> float:
    a = qa * _TAU / TURN
    return a - _TAU if a >= math.pi else a


def decode_frames(data: bytes) -> list[bytes]:
    if data[0] != BATCH:
        return [data]
    r = _Reader(data)
    r.i = 1
    out = []
    while r.i < len(data):
        out.append(r.raw(r.u()))
    return out


def decode_snapshot(data: bytes, base: Base) -> dict[str, Any]:
    """The JSON-shaped message for one snapshot frame; updates ``base`` like the client does."""
    r = _Reader(data)
    assert r.u8() == SNAPSHOT
    full = r.u8() & 1
    if full:
        base.clear()
    msg: dict[str, Any] = {"t": "s", "k": r.u()}
    if full:
        msg["full"] = 1
    nw = []
    for _ in range(r.u()):
        sid = r.u()
        name = r.raw(r.u()).decode()
        sk, bot, cls, kills, flags = r.u(), r.u8(), r.u(), r.u(), r.u8()
        qa, qm = r.u(), r.u()
        pv = [r.h() / Q, r.h() / Q]
        pts = r.u()
        x, y = r.h(), r.h()
        base[sid] = (x, y, qa, qm)
        tr = [x / Q, y / Q]
        for _ in range(pts - 1):
            x += r.s()
            y += r.s()
            tr += [x / Q, y / Q]
        entry = {"id": sid, "n": name, "sk": sk, "bot": bot, "m": qm / 10, "a": _angle(qa), "f": flags, "k": kills, "c": cls}
        nw.append({**entry, "tr": tr, "pv": pv})
    if nw:
        msg["nw"] = nw
    sn = []
    sid = 0
    for _ in range(r.u()):
        sid += r.s()
        flags = r.u8()
        if flags & ABSOLUTE:
            q = (r.h(), r.h(), r.u(), r.u())
        else:
            px, py, pa, pm = base[sid]
            q = (px + r.s(), py + r.s(), (pa + r.s()) % TURN, pm + r.s())
        base[sid] = q
        sn.append([sid, q[0] / Q, q[1] / Q, _angle(q[2]), q[3] / 10, flags & ~ABSOLUTE])
    msg["sn"] = sn
    gone = [r.u() for _ in range(r.u())]
    for sid in gone:
        base.pop(sid, None)
    if gone:
        msg["gone"] = gone
    fa = []
    fid = 0
    for _ in range(r.u()):
        fid += r.u()
        x, y, rr, value, color, age, kind = r.h(), r.h(), r.u(), r.u(), r.c(), r.s(), r.u8()
        fa.append([fid, x / Q, y / Q, rr / 10, value, color, msg["k"] - age, kind])
    if fa:
        msg["fa"] = fa
    fr = []
    fid = 0
    for _ in range(r.u()):
        fid += r.u()
        fr.append(fid)
    if fr:
        msg["fr"] = fr
    eats = []
    for _ in range(r.u()):
        sid, fid, x, y, value, color = r.u(), r.u(), r.h(), r.h(), r.u(), r.c()
        eats.append({"type": "eat", "id": sid, "x": x / Q, "y": y / Q, "value": value, "color": color, "foodId": fid})
    rest = json.loads(r.raw(len(data) - r.i))
    ev = eats + rest.pop("ev", [])
    if ev:
        msg["ev"] = ev
    msg.update(rest)
    return msg
