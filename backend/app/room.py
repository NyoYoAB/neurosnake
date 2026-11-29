"""One arena: the authoritative 20 Hz loop, its players and bots, and per-client snapshots.

Network model (see ``frontend/src/game/net/netSession.ts`` for the other side):

* every tick each client receives the head position of every snake in its view;
  the client rebuilds bodies by pushing heads onto a trail trimmed by length,
  exactly like the server does, so bodies cost nothing on the wire;
* a snake entering a client's view is sent once with its full trail;
* food is sent as deltas against the set of food the client already knows;
* if a client falls behind (its outbound queue fills), its state is reset and the
  next snapshot is a full one (``full: 1``).
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from . import metrics
from .progress import match_xp
from .security import TokenBucket, clean_name
from .sim.bots import BotBrain, bot_think, make_brain
from .sim.config import DT, TICK_RATE, S
from .sim.rng import wrap_angle
from .sim.skins import BASE_SKINS, BOT_NAMES, SKIN_COUNT
from .sim.world import Snake, World
from .snapcodec import Base, encode_batch, encode_snapshot

log = logging.getLogger("neurosnake.room")

QUEUE_MAX = 40
BATCH_MAX = 8
LEADERBOARD_EVERY = 10
VIEW_PAD = 160


def _r1(v: float) -> float:
    return round(v, 1)


class Outbox:
    """Bounded per-connection queue drained by a writer task. Text messages are JSON; bytes
    are binary snapshot frames."""

    def __init__(self, send: Callable[[str], Awaitable[None]], send_bytes: Callable[[bytes], Awaitable[None]] | None = None) -> None:
        self.q: asyncio.Queue[str | bytes] = asyncio.Queue(QUEUE_MAX)
        self.send = send
        self.send_bytes = send_bytes
        self.overflowed = False
        self.kick: Callable[[], object] = lambda: None

    def push(self, msg: str | bytes) -> bool:
        try:
            self.q.put_nowait(msg)
            return True
        except asyncio.QueueFull:
            # drop everything queued: the next snapshot will be a full resync
            while not self.q.empty():
                self.q.get_nowait()
            self.overflowed = True
            metrics.inc("neurosnake_outbox_overflows_total")
            return False

    async def run(self) -> None:
        while True:
            batch = [await self.q.get()]
            # behind (slow link or busy server): coalesce what is queued, one frame per run of
            # the same kind, in order: a JSON array of texts, a batch frame of binaries
            while not self.q.empty() and len(batch) < BATCH_MAX:
                batch.append(self.q.get_nowait())
            i = 0
            while i < len(batch):
                j = i + 1
                binary = isinstance(batch[i], bytes)
                while j < len(batch) and isinstance(batch[j], bytes) == binary:
                    j += 1
                run = batch[i:j]
                if binary:
                    assert self.send_bytes is not None
                    frames = [m for m in run if isinstance(m, bytes)]
                    await self.send_bytes(frames[0] if len(frames) == 1 else encode_batch(frames))
                else:
                    texts = [m for m in run if isinstance(m, str)]
                    await self.send(texts[0] if len(texts) == 1 else "[" + ",".join(texts) + "]")
                i = j


@dataclass(eq=False)
class Player:
    guest_id: str
    name: str
    skin: int
    cls: int = 0
    vw: float = 1200
    vh: float = 900
    snake: Snake | None = None
    outbox: Outbox | None = None
    disconnected_at: float | None = None
    known_snakes: set[int] = field(default_factory=set)
    known_food: set[int] = field(default_factory=set)
    full: bool = True
    focus_id: int | None = None
    killer_id: int | None = None
    pending_dead: dict[str, Any] | None = None
    input_bucket: TokenBucket = field(default_factory=lambda: TokenBucket(40, 80))
    spawn_bucket: TokenBucket = field(default_factory=lambda: TokenBucket(1, 3))
    abuse: int = 0
    #: snapshots as binary frames, and what this client last received of each serpent there
    binary: bool = False
    qbase: Base = field(default_factory=dict)
    #: the client tick of the last input applied (-1: none since this snake spawned or the
    #: client connected), and the world tick when it arrived
    input_q: int = -1
    input_tick: int = 0

    @property
    def connected(self) -> bool:
        return self.outbox is not None


ResultFn = Callable[[str, str, str, dict[str, Any]], None]


class Room:
    def __init__(
        self,
        code: str,
        mode: str,
        max_humans: int,
        snake_target: int,
        min_bots: int,
        seed: int,
        on_result: ResultFn | None = None,
        reconnect_grace_s: float = 15.0,
    ) -> None:
        self.code = code
        self.mode = mode
        self.max_humans = max_humans
        self.snake_target = snake_target
        self.min_bots = min_bots
        self.world = World(seed)
        self.players: dict[str, Player] = {}
        self.brains: dict[int, BotBrain] = {}
        self.used_names: set[str] = set()
        self.respawn_at: list[int] = []
        self.on_result = on_result
        self.reconnect_grace_s = reconnect_grace_s
        self.created = time.monotonic()
        self.empty_since: float | None = time.monotonic()
        self.closed = False
        self.task: asyncio.Task[None] | None = None
        self.tick_ms = 0.0
        for i in range(self._bot_target()):
            self._spawn_bot(120 + i * 140 if i < 3 else None)
        for _ in range(40):
            self._step()

    # ---------- population ----------
    @property
    def humans(self) -> int:
        return len(self.players)

    def has_room(self) -> bool:
        return self.humans < self.max_humans

    def _bot_target(self) -> int:
        humans_alive = sum(1 for p in self.players.values() if p.snake is not None and p.snake.alive)
        return max(self.min_bots, self.snake_target - humans_alive)

    def _bots_alive(self) -> int:
        return sum(1 for s in self.world.snakes if s.alive and s.is_bot)

    def _spawn_bot(self, mass: float | None = None) -> None:
        w = self.world
        rng = w.rng
        free = [n for n in BOT_NAMES if n not in self.used_names]
        name = rng.pick(free) if free else f"{rng.pick(BOT_NAMES)} {rng.int(2, 99)}"
        while name in self.used_names:
            name = f"{rng.pick(BOT_NAMES)} {rng.int(2, 99)}"
        self.used_names.add(name)
        s = w.spawn_snake(
            name, rng.int(0, BASE_SKINS - 1), True, mass if mass is not None else S["startMass"] + rng.int(0, 40), rng.int(0, 4)
        )
        s.shield_ticks = 0
        self.brains[s.id] = make_brain(rng)

    def _unique_name(self, name: str) -> str:
        taken = {s.name for s in self.world.snakes if s.alive}
        if name not in taken:
            return name
        for i in range(2, 100):
            cand = f"{name[:13]}#{i}"
            if cand not in taken:
                return cand
        return name

    # ---------- players ----------
    def join(self, guest_id: str, name: str, skin: int, outbox: Outbox, vw: float, vh: float, cls: int = 0) -> Player:
        """Adds a player, or re-attaches a reconnecting one to their snake."""
        p = self.players.get(guest_id)
        if p is None:
            p = Player(guest_id=guest_id, name=clean_name(name), skin=skin % SKIN_COUNT, cls=cls)
            self.players[guest_id] = p
            self._spawn_player(p)
        p.outbox = outbox
        p.disconnected_at = None
        p.vw, p.vh = vw, vh
        p.known_snakes.clear()
        p.known_food.clear()
        p.qbase.clear()
        p.full = True
        p.input_q = -1  # a new connection restarts the client's tick clock
        self.empty_since = None
        return p

    def _spawn_player(self, p: Player) -> None:
        if p.snake is not None and p.snake.alive:
            return
        if p.snake is not None:
            self.world.remove_snake(p.snake.id)
        s = self.world.spawn_snake(self._unique_name(p.name), p.skin, False, None, p.cls)
        s.meta["guest"] = p.guest_id
        p.snake = s
        p.focus_id = s.id
        p.killer_id = None
        p.pending_dead = None
        p.input_q = -1

    def respawn(self, p: Player, name: str, skin: int, cls: int = 0) -> None:
        if p.snake is not None and p.snake.alive:
            return
        if not p.spawn_bucket.allow():
            return
        p.name = clean_name(name, p.name)
        p.skin = skin % SKIN_COUNT
        p.cls = cls
        self._spawn_player(p)

    def pick_upgrade(self, p: Player, index: int) -> None:
        s = p.snake
        if s is not None and s.alive and 0 <= index < len(s.offer):
            s.pick_input = index  # applied at the start of the next tick

    def set_input(self, p: Player, angle: float, boost: bool, ability: bool = False, mutation: bool = False, q: int | None = None) -> None:
        s = p.snake
        if s is None or not s.alive:
            return
        s.target_angle = wrap_angle(angle)
        s.boost_input = boost
        if q is not None and q >= p.input_q:
            p.input_q = q
            p.input_tick = self.world.tick
        if ability:
            s.ability_input = True  # consumed by the next tick
        if mutation:
            s.mut_input = True

    def disconnect(self, p: Player) -> None:
        p.outbox = None
        p.disconnected_at = time.monotonic()
        if p.snake is not None and p.snake.alive:
            # keep gliding straight while the client tries to reconnect
            p.snake.target_angle = p.snake.angle
            p.snake.boost_input = False

    def leave(self, p: Player) -> None:
        if p.snake is not None and p.snake.alive:
            self.world.kill_snake(p.snake, None, "left")
        self._record(p)
        self.players.pop(p.guest_id, None)
        if not self.players:
            self.empty_since = time.monotonic()

    def _record(self, p: Player) -> int | None:
        """Saves the life once and returns the XP it earned (None if nothing was recorded)."""
        s = p.snake
        if s is None or self.on_result is None or s.meta.get("recorded"):
            return None
        s.meta["recorded"] = True
        result = {
            "max_mass": int(s.stats.max_mass),
            "final_mass": int(s.mass),
            "kills": s.kills,
            "seconds": round((self.world.tick - s.stats.born_tick) / TICK_RATE),
            "best_rank": s.stats.best_rank,
        }
        result["xp"] = match_xp(result)
        self.on_result(p.guest_id, p.name, self.mode, result)
        return result["xp"]

    # ---------- loop ----------
    async def run(self) -> None:
        loop = asyncio.get_running_loop()
        next_t = loop.time()
        try:
            while not self.closed:
                t0 = time.perf_counter()
                self.tick()
                spent = time.perf_counter() - t0
                self.tick_ms = self.tick_ms * 0.95 + spent * 1000 * 0.05
                if spent > DT:
                    metrics.inc("neurosnake_tick_overruns_total", f'mode="{self.mode}"')
                next_t += DT
                delay = next_t - loop.time()
                if delay < -0.5:
                    next_t = loop.time()  # badly behind: drop time instead of spiralling
                await asyncio.sleep(max(0.0, delay))
        except asyncio.CancelledError:
            pass
        except Exception:  # pragma: no cover - logged, room is closed by the manager
            log.exception("room %s crashed", self.code)
            self.closed = True

    def _step(self) -> list[dict[str, Any]]:
        w = self.world
        if any(not s.alive for s in w.snakes):
            w.snakes = [s for s in w.snakes if s.alive]
        for s in w.snakes:
            if s.alive and s.is_bot:
                b = self.brains.get(s.id)
                if b is not None:
                    bot_think(w, s, b)
        w.step()
        for e in w.events:
            if e["type"] == "death":
                s = next((x for x in w.snakes if x.id == e["id"]), None)
                if s is not None and s.is_bot:
                    self.used_names.discard(s.name)
                    self.brains.pop(s.id, None)
                    self.respawn_at.append(w.tick + 40 + w.rng.int(0, 60))
        due = [t for t in self.respawn_at if t <= w.tick]
        if due:
            self.respawn_at = [t for t in self.respawn_at if t > w.tick]
            for _ in due:
                if self._bots_alive() < self._bot_target():
                    self._spawn_bot()
        # top up when humans leave or die
        if self._bots_alive() + len(self.respawn_at) < self._bot_target() and w.tick % 20 == 0:
            self._spawn_bot()
        return w.events

    def tick(self) -> None:
        events = self._step()
        w = self.world
        by_id = {s.id: s for s in w.snakes}
        for e in events:
            if e["type"] != "death":
                continue
            victim = by_id.get(e["id"])
            killer = by_id.get(e["killer"]) if e["killer"] is not None else None
            e["vn"] = victim.name if victim else ""
            e["kn"] = killer.name if killer else None
            if victim is not None and not victim.is_bot:
                p = self.players.get(victim.meta.get("guest", ""))
                if p is not None and p.snake is victim:
                    p.killer_id = killer.id if killer else None
                    p.pending_dead = {
                        "id": victim.id,
                        "killer": killer.name if killer else None,
                        "cause": e["cause"],
                        "maxMass": int(victim.stats.max_mass),
                        "finalMass": int(e["mass"]),
                        "kills": victim.kills,
                        "seconds": round((w.tick - victim.stats.born_tick) / TICK_RATE),
                        "bestRank": victim.stats.best_rank,
                    }
                    xp = self._record(p)
                    if xp is not None:
                        p.pending_dead["xp"] = xp

        now = time.monotonic()
        for p in list(self.players.values()):
            if p.disconnected_at is not None and now - p.disconnected_at > self.reconnect_grace_s:
                self.leave(p)

        bounds = {s.id: _bounds(s) for s in w.snakes if s.alive}
        lb = w.leaderboard()
        send_lb = w.tick % LEADERBOARD_EVERY == 0
        lb_top = [[s.id, s.name, int(s.mass), s.skin] for s in lb[:10]] if send_lb else None
        for p in self.players.values():
            if p.outbox is not None:
                self._send_snapshot(p, events, bounds, lb, lb_top)

    def _focus(self, p: Player) -> Snake | None:
        w = self.world
        s = p.snake
        if s is not None and s.alive:
            return s
        for cand in (p.killer_id, p.focus_id):
            if cand is not None:
                t = w.get_snake(cand)
                if t is not None and t.alive:
                    p.focus_id = t.id
                    return t
        lb = w.leaderboard()
        if lb:
            p.focus_id = lb[0].id
            return lb[0]
        return None

    def _send_snapshot(
        self,
        p: Player,
        events: list[dict[str, Any]],
        bounds: dict[int, tuple[float, float, float, float]],
        lb: list[Snake],
        lb_top: list[list[Any]] | None,
    ) -> None:
        assert p.outbox is not None
        w = self.world
        if p.outbox.overflowed:
            p.outbox.overflowed = False
            p.known_snakes.clear()
            p.known_food.clear()
            p.qbase.clear()
            p.full = True
        focus = self._focus(p)
        if focus is not None:
            cx, cy = focus.trail[0]
        else:
            cx = cy = 0.0
        hw, hh = p.vw + VIEW_PAD, p.vh + VIEW_PAD
        x0, x1, y0, y1 = cx - hw, cx + hw, cy - hh, cy + hh

        sn: list[list[Any]] = []
        nw: list[dict[str, Any]] = []
        visible: set[int] = set()
        for s in w.snakes:
            if not s.alive:
                continue
            bx0, bx1, by0, by1 = bounds[s.id]
            if bx1 < x0 or bx0 > x1 or by1 < y0 or by0 > y1:
                continue
            visible.add(s.id)
            hx, hy = s.trail[0]
            flags = (1 if s.boosting else 0) | (2 if s.shield_ticks > 0 else 0) | (4 if s.ability_ticks > 0 else 0)
            if s.mut_ticks > 0:
                flags |= 8 if s.mut_active == 0 else 16 if s.mut_active == 1 else 0
            if s.apex:
                flags |= 32
            if s.id in p.known_snakes and s.warp_tick != w.tick - 1:
                sn.append([s.id, _r1(hx), _r1(hy), round(s.angle, 3), round(s.mass, 1), flags])
            else:
                flat: list[float] = []
                for pt in s.trail:
                    flat.append(_r1(pt[0]))
                    flat.append(_r1(pt[1]))
                nw.append(
                    {
                        "id": s.id,
                        "n": s.name,
                        "sk": s.skin,
                        "bot": 1 if s.is_bot else 0,
                        "m": round(s.mass, 1),
                        "a": round(s.angle, 3),
                        "f": flags,
                        "k": s.kills,
                        "c": s.cls,
                        "tr": flat,
                        "pv": [_r1(s.prev_x), _r1(s.prev_y)],
                    }
                )
        gone = [i for i in p.known_snakes if i not in visible]
        p.known_snakes = visible

        food_vis: set[int] = set()
        fa: list[list[Any]] = []
        known_food = p.known_food
        rad = math.hypot(hw, hh)
        food = w.food
        for fid in w.food_grid.query(cx, cy, rad):
            f = food.get(fid)
            if f is None or f.x < x0 or f.x > x1 or f.y < y0 or f.y > y1:
                continue
            food_vis.add(fid)
            if fid not in known_food:
                fa.append([fid, _r1(f.x), _r1(f.y), round(f.r, 1), f.value, f.color, f.born, f.kind])
        fr = [i for i in known_food if i not in food_vis]
        p.known_food = food_vis

        ev: list[dict[str, Any]] = []
        for e in events:
            et = e["type"]
            if et == "death":
                ev.append(_round_event(e))
            elif et in ("eat", "evolve", "ability", "upgrade", "mutation", "mutate", "warp", "bite") and e["id"] in visible:
                ev.append(_round_event(e))
            elif et == "apex":  # arena-wide: everyone hears the Apex come and go
                ev.append(_round_event(e))

        msg: dict[str, Any] = {"t": "s", "k": w.tick, "sn": sn}
        if p.full:
            msg["full"] = 1
            p.full = False
        if nw:
            msg["nw"] = nw
        if gone:
            msg["gone"] = gone
        if fa:
            msg["fa"] = fa
        if fr:
            msg["fr"] = fr
        if ev:
            msg["ev"] = ev
        me = p.snake
        msg["you"] = me.id if me is not None and me.alive else None
        msg["fo"] = focus.id if focus is not None else None
        ap = w.apex
        if ap is not None and ap.alive:
            # the Apex is tracked arena-wide (HUD bar, minimap) even when off screen
            ax, ay = ap.trail[0]
            msg["ax"] = [ap.id, _r1(ax), _r1(ay), round(ap.mass / w.apex_base, 3), max(0, w.apex_until - w.tick)]
        if w.storms:
            msg["st"] = [[st.id, _r1(st.x), _r1(st.y), round(st.r, 1), st.age, st.life] for st in w.storms]
        if me is not None and me.alive:
            msg["kl"] = me.kills
            msg["ab"] = [me.ability_cd, me.ability_ticks]
            msg["up"] = me.ups
            msg["mu"] = [me.mut, me.mut_hold, me.mut_active, me.mut_ticks]
            if p.input_q >= 0:
                # the input arrived after tick input_tick, so it has steered every tick since;
                # the client's clock kept running too, one tick per tick, while it was unchanged
                msg["iq"] = p.input_q + w.tick - p.input_tick - 1
            if me.offer:
                msg["of"] = me.offer
        if p.pending_dead is not None:
            msg["dead"] = p.pending_dead
            p.pending_dead = None
        if lb_top is not None:
            msg["lb"] = lb_top
            msg["tot"] = len(lb)
            msg["rk"] = lb.index(me) + 1 if me is not None and me.alive and me in lb else 0
        if p.binary:
            p.outbox.push(encode_snapshot(msg, p.qbase))
        else:
            p.outbox.push(json.dumps(msg, separators=(",", ":")))

    def welcome(self, p: Player) -> str:
        return json.dumps(
            {
                "t": "welcome",
                "room": self.code,
                "mode": self.mode,
                "you": p.snake.id if p.snake is not None and p.snake.alive else None,
                "tick": self.world.tick,
                "tickRate": TICK_RATE,
                "guest": p.guest_id,
                "name": p.snake.name if p.snake else p.name,
            },
            separators=(",", ":"),
        )

    def stats(self) -> dict[str, Any]:
        return {
            "code": self.code if self.mode == "quick" else "private",
            "mode": self.mode,
            "humans": self.humans,
            "snakes": sum(1 for s in self.world.snakes if s.alive),
            "tickMs": round(self.tick_ms, 2),
        }


def _bounds(s: Snake) -> tuple[float, float, float, float]:
    xs = [p[0] for p in s.trail]
    ys = [p[1] for p in s.trail]
    return min(xs), max(xs), min(ys), max(ys)


def _round_event(e: dict[str, Any]) -> dict[str, Any]:
    out = dict(e)
    for k in ("x", "y", "mass"):
        if k in out:
            out[k] = _r1(out[k])
    return out
