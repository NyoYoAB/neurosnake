"""Authoritative arena simulation. Mirrors ``frontend/src/game/sim/world.ts`` rule for rule."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Literal

from .config import (
    CONFIG,
    DT,
    ENERGY_BURST,
    MUTATIONS,
    PHANTOM,
    PHASE_DASH,
    REINFORCED,
    STORM,
    STORMS,
    TICK_RATE,
    TITAN,
    UPGRADE_CHOICES,
    UPGRADES,
    VENOM,
    VIPER,
    WORLD_RADIUS,
    F,
    S,
    class_of,
    length_for,
    magnet_for,
    radius_for,
    stage_for,
    turn_rate_for,
    upgrade_bonus,
)
from .rng import Rng, wrap_angle
from .skins import FOOD_COLORS, SKIN_COLORS
from .spatial import IdGrid, SpatialHash
from .terrain import TERRAIN, Disc, Terrain, inside

R = WORLD_RADIUS
TC = CONFIG["terrain"]
AP = CONFIG["apex"]


Cause = Literal["body", "head", "wall", "left", "pillar", "lava"]


@dataclass(slots=True)
class Food:
    id: int
    x: float
    y: float
    r: float
    value: int
    color: int
    born: int
    #: 0 plain, 1 mutation fragment, 2 storm crystal
    kind: int = 0


FOOD_PLAIN, FOOD_FRAGMENT, FOOD_CRYSTAL = 0, 1, 2


def js_round(x: float) -> int:
    """JavaScript Math.round (halves round up), so both simulations agree."""
    return math.floor(x + 0.5)


@dataclass(slots=True)
class Storm:
    """A drifting energy storm: drains mass inside but keeps spawning rich crystals."""

    id: int
    x: float
    y: float
    vx: float
    vy: float
    r: float
    age: int
    life: int


@dataclass(slots=True)
class Stats:
    born_tick: int
    max_mass: float
    food_eaten: float = 0
    best_rank: int = 999


@dataclass(slots=True, eq=False)
class Snake:
    id: int
    name: str
    skin: int
    is_bot: bool
    trail: list[list[float]]
    trail_len: float
    angle: float
    target_angle: float
    mass: float
    stage: int
    shield_ticks: int
    #: class id: 0 Viper, 1 Phantom, 2 Titan, 3 Storm, 4 Venom
    cls: int
    stats: Stats
    alive: bool = True
    boost_input: bool = False
    boosting: bool = False
    kills: int = 0
    drop_acc: float = 0.0
    prev_x: float = 0.0
    prev_y: float = 0.0
    #: free-form owner data (bot brain, player session...)
    meta: dict[str, Any] = field(default_factory=dict)
    ability_cd: int = 0
    ability_ticks: int = 0
    ability_input: bool = False
    surge: bool = False
    #: upgrade counts by upgrade id
    ups: list[int] = field(default_factory=lambda: [0] * len(UPGRADES))
    #: upgrade ids currently offered (empty when no choice is pending)
    offer: list[int] = field(default_factory=list)
    offers_queued: int = 0
    #: highest stage reached this life (offers are granted once per stage)
    peak_stage: int = 1
    #: index into offer chosen by the controller, -1 for none; consumed every tick
    pick_input: int = -1
    #: held mutation kind (-1 none) and ticks left to use it
    mut: int = -1
    mut_hold: int = 0
    #: running mutation effect (-1 none) and its ticks left
    mut_active: int = -1
    mut_ticks: int = 0
    #: use the held mutation; consumed every tick
    mut_input: bool = False
    #: ticks before a portal can be used again
    portal_cd: int = 0
    #: tick of the last portal jump (-1 never); the room re-sends the whole body then
    warp_tick: int = -1
    #: the colossal Apex creature (driven by the world, never by a player or a bot brain)
    apex: bool = False
    #: ticks before this serpent can bite the Apex again
    bite_cd: int = 0


@dataclass(slots=True)
class BodyRef:
    snake: Snake
    idx: int
    x: float
    y: float


class World:
    def __init__(self, seed: int = 1337, food_target: int | None = None, terrain: Terrain = TERRAIN) -> None:
        self.rng = Rng(seed)
        #: biome hazards (a flat arena in some unit tests)
        self.terrain = terrain
        self.tick = 0
        self.snakes: list[Snake] = []
        self.food: dict[int, Food] = {}
        self.events: list[dict[str, Any]] = []
        self._queued: list[dict[str, Any]] = []
        self._in_step = False
        self.food_grid = IdGrid(128)
        self.body_hash: SpatialHash[BodyRef] = SpatialHash(64)
        self._next_id = 1
        self.food_target = food_target if food_target is not None else F["target"]
        self.storms: list[Storm] = []
        self._fragments = 0
        self._crystals = 0
        for _ in range(self.food_target):
            self.spawn_food()
        #: tick at which the next storm forms
        self.next_storm_tick: float = js_round(self.rng.range(*STORMS["firstDelay"]) * TICK_RATE)
        #: the Apex creature while it roams the arena
        self.apex: Snake | None = None
        #: its mass on arrival (bites and the slain threshold are shares of it)
        self.apex_base = 0.0
        #: tick at which it leaves if not slain
        self.apex_until = 0
        #: tick at which the next Apex arrives; a warning goes out `warning` seconds before
        self.next_apex_tick: float = js_round(self.rng.range(*AP["firstDelay"]) * TICK_RATE)
        self._apex_warned = False
        self._apex_angle = 0.0
        #: mass each serpent has bitten off the current Apex
        self._apex_bites: dict[int, float] = {}
        #: set by _check_collision when the head touched the Apex's tail
        self._bite_hit: Snake | None = None

    # ---------- food ----------
    def spawn_food(
        self,
        x: float | None = None,
        y: float | None = None,
        value: int | None = None,
        color: int | None = None,
        r: float | None = None,
        kind: int = FOOD_PLAIN,
    ) -> Food:
        rng = self.rng
        if x is None or y is None:
            a = rng.range(0, math.pi * 2)
            d = math.sqrt(rng.next()) * (R - 40)
            x = math.cos(a) * d
            y = math.sin(a) * d
        pillar = inside(self.terrain.pillars, x, y, 4)
        if pillar is not None:
            dx, dy = x - pillar.x, y - pillar.y
            d = math.hypot(dx, dy) or 1
            x = pillar.x + ((dx or 1) / d) * (pillar.r + 8)
            y = pillar.y + (dy / d) * (pillar.r + 8)
        if value is None:
            value = 3 if rng.next() < 0.08 else 2 if rng.next() < 0.3 else 1
        f = Food(
            id=self._next_id,
            x=x,
            y=y,
            value=value,
            r=r if r is not None else min(F["maxRadius"] + 6, F["minRadius"] + value * 1.4 + rng.range(0, 1.5)),
            color=color if color is not None else rng.pick(FOOD_COLORS),
            born=self.tick,
            kind=kind,
        )
        if kind == FOOD_FRAGMENT:
            self._fragments += 1
        elif kind == FOOD_CRYSTAL:
            self._crystals += 1
        self._next_id += 1
        self.food[f.id] = f
        self.food_grid.add(f.id, x, y)
        return f

    def remove_food(self, f: Food) -> None:
        if self.food.pop(f.id, None) is None:
            return
        if f.kind == FOOD_FRAGMENT:
            self._fragments -= 1
        elif f.kind == FOOD_CRYSTAL:
            self._crystals -= 1
        self.food_grid.remove(f.id, f.x, f.y)

    def query_food(self, x: float, y: float, r: float) -> list[Food]:
        food = self.food
        out = []
        for i in self.food_grid.query(x, y, r):
            f = food.get(i)
            if f is not None:
                out.append(f)
        return out

    # ---------- snakes ----------
    def spawn_snake(self, name: str, skin: int, is_bot: bool, mass: float | None = None, cls: int = 0) -> Snake:
        if mass is None:
            mass = S["startMass"]
        px, py = self._find_spawn_point()
        angle = math.atan2(-py, -px) + self.rng.range(-0.8, 0.8)
        s = Snake(
            id=self._next_id,
            name=name,
            skin=skin,
            is_bot=is_bot,
            trail=[],
            trail_len=0,
            angle=angle,
            target_angle=angle,
            mass=mass,
            stage=stage_for(mass),
            shield_ticks=S["spawnShieldTicks"],
            peak_stage=stage_for(mass),
            cls=max(0, min(4, int(cls))),
            stats=Stats(born_tick=self.tick, max_mass=mass),
            prev_x=px,
            prev_y=py,
        )
        self._next_id += 1
        length = length_for(mass)
        step = S["baseSpeed"] * DT
        d = 0.0
        ca, sa = math.cos(angle), math.sin(angle)
        while d <= length + step:
            s.trail.append([px - ca * d, py - sa * d])
            d += step
        s.trail_len = (len(s.trail) - 1) * step
        self.snakes.append(s)
        self._emit({"type": "spawn", "id": s.id})
        return s

    def _hazard_near(self, x: float, y: float, margin: float) -> bool:
        """Near a hazard that a newborn serpent must not appear in."""
        t = self.terrain
        return any(inside(items, x, y, margin) is not None for items in (t.pillars, t.lava, t.whirlpools, t.portals))

    def _find_spawn_point(self) -> tuple[float, float]:
        best = (0.0, 0.0)
        best_score = math.inf
        for _ in range(24):
            a = self.rng.range(0, math.pi * 2)
            d = math.sqrt(self.rng.next()) * R * 0.78
            p = (math.cos(a) * d, math.sin(a) * d)
            score = 1e6 if self._hazard_near(p[0], p[1], 160) else 0.0
            for s in self.snakes:
                if not s.alive:
                    continue
                for j in range(0, len(s.trail), 4):
                    dx, dy = s.trail[j][0] - p[0], s.trail[j][1] - p[1]
                    dd = dx * dx + dy * dy
                    if dd < 400 * 400:
                        score += 1 + (400 * 400 - dd) / 4000
            if score < best_score:
                best_score = score
                best = p
            if score == 0:
                break
        return best

    def get_snake(self, id_: int) -> Snake | None:
        for s in self.snakes:
            if s.id == id_:
                return s
        return None

    # ---------- simulation ----------
    def _emit(self, e: dict[str, Any]) -> None:
        (self.events if self._in_step else self._queued).append(e)

    def step(self) -> None:
        self.events = self._queued
        self._queued = []
        self._in_step = True
        alive = [s for s in self.snakes if s.alive]

        for s in alive:
            self._handle_upgrade(s)
            self._trigger_ability(s)
            self._handle_mutation(s, alive)
        self._steer_apex()
        for s in alive:
            if s.apex:
                self._move_apex(s)
            else:
                self._move_snake(s)
        self._siphon(alive)
        self._rebuild_body_hash(alive)

        deaths: dict[Snake, tuple[Snake | None, Cause]] = {}
        for s in alive:
            if s.shield_ticks > 0:
                s.shield_ticks -= 1
                continue
            hit = self._check_collision(s)
            if hit is None:
                if self._bite_hit is not None:
                    self._bite(s, self._bite_hit)
                continue
            killer, cause = hit
            if cause == "head" and killer is not None:
                # smaller snake dies, near-equal both die; an active Titan always wins
                s_t, k_t = is_active(s, TITAN), is_active(killer, TITAN)
                a = s.mass * (1 + upgrade_bonus(s.ups, "headon"))
                b = killer.mass * (1 + upgrade_bonus(killer.ups, "headon"))
                s_dies = False if s_t else True if k_t else a <= b * 1.05
                k_dies = False if k_t else True if s_t else b <= a * 1.05
                if s_dies:
                    deaths[s] = hit
                if k_dies and not killer.apex and killer.shield_ticks <= 0 and killer not in deaths:
                    deaths[killer] = (s, "head")
            elif cause != "body" or not body_proof(s):
                deaths[s] = hit

        for s in alive:
            if s not in deaths and not s.apex:
                self._eat(s)

        for s, (killer, cause) in deaths.items():
            self.kill_snake(s, killer, cause)
        for s in alive:
            if s.ability_ticks > 0:
                s.ability_ticks -= 1
            if s.mut_ticks > 0:
                s.mut_ticks -= 1
                if s.mut_ticks == 0:
                    s.mut_active = -1
            if s.bite_cd > 0:
                s.bite_cd -= 1

        n = 0
        while len(self.food) < self.food_target and n < F["spawnPerTick"]:
            n += 1
            self.spawn_food()
        self._update_storms()
        self._spawn_fragments()
        self._update_apex()

        self._update_ranks()
        self.tick += 1
        self._in_step = False

    def _handle_mutation(self, s: Snake, alive: list[Snake]) -> None:
        """Uses (or lets expire) a held mutation."""
        if s.mut >= 0:
            if s.mut_input:
                kind = s.mut
                k = MUTATIONS["kinds"][kind]
                s.mut = -1
                s.mut_hold = 0
                hx, hy = s.trail[0]
                self._emit({"type": "mutate", "id": s.id, "kind": kind, "x": hx, "y": hy})
                if kind == ENERGY_BURST:
                    self._energy_burst(s, alive)
                else:
                    s.mut_active = kind
                    s.mut_ticks = js_round(k["duration"] * TICK_RATE)
            else:
                s.mut_hold -= 1
                if s.mut_hold <= 0:
                    s.mut = -1
                    s.mut_hold = 0
        s.mut_input = False

    def _energy_burst(self, s: Snake, alive: list[Snake]) -> None:
        """Knocks a share of mass off every rival nearby, scattered as food."""
        k = MUTATIONS["kinds"][ENERGY_BURST]
        rng = self.rng
        hx, hy = s.trail[0]
        for o in alive:
            if o is s or not o.alive or o.shield_ticks > 0 or phased(o):
                continue
            ox, oy = o.trail[0]
            if math.hypot(ox - hx, oy - hy) > k["radius"]:
                continue
            loss = min(o.mass * k["ratio"], o.mass - S["startMass"])
            if loss <= 0:
                continue
            o.mass -= loss
            pieces = min(8, math.ceil(loss / 3))
            v = max(1, js_round(loss / pieces))
            colors = SKIN_COLORS[o.skin] if 0 <= o.skin < len(SKIN_COLORS) else SKIN_COLORS[0]
            # scattered beyond the victim's own reach, so it cannot simply swallow it back
            ring = radius_for(o.mass) + 70
            for i in range(pieces):
                a = rng.range(0, math.pi * 2)
                d = ring + rng.range(0, 70)
                self.spawn_food(ox + math.cos(a) * d, oy + math.sin(a) * d, v, colors[i % len(colors)])

    def _update_storms(self) -> None:
        """Forms, drifts, drains and feeds energy storms."""
        rng = self.rng
        if self.tick >= self.next_storm_tick:
            a = rng.range(0, math.pi * 2)
            d = math.sqrt(rng.next()) * R * 0.6
            self.spawn_storm(math.cos(a) * d, math.sin(a) * d, rng.range(*STORMS["radius"]))
        warm = STORMS["warmup"] * TICK_RATE
        fade = STORMS["fade"] * TICK_RATE
        start_mass = S["startMass"]
        for st in self.storms:
            st.age += 1
            st.x += st.vx * DT
            st.y += st.vy * DT
            dc = math.hypot(st.x, st.y)
            if dc + st.r * 0.3 > R * 0.85 and dc > 0:
                st.vx = (-st.x / dc) * STORMS["drift"]
                st.vy = (-st.y / dc) * STORMS["drift"]
            if st.age < warm or st.age > st.life - fade:
                continue
            for s in self.snakes:
                if not s.alive or s.shield_ticks > 0:
                    continue
                hx, hy = s.trail[0]
                if math.hypot(hx - st.x, hy - st.y) > st.r:
                    continue
                loss = s.mass * STORMS["drainPerSec"] * DT
                if s.mass - loss >= start_mass:
                    s.mass -= loss
            i = 0
            while i < STORMS["foodPerTick"] and self._crystals < STORMS["foodCap"]:
                i += 1
                ca = rng.range(0, math.pi * 2)
                cd = math.sqrt(rng.next()) * st.r * 0.92
                v = rng.int(*STORMS["foodValue"])
                col = STORMS["colors"][rng.int(0, len(STORMS["colors"]) - 1)]
                self.spawn_food(st.x + math.cos(ca) * cd, st.y + math.sin(ca) * cd, v, col, None, FOOD_CRYSTAL)
        self.storms = [st for st in self.storms if st.age < st.life]

    def spawn_storm(self, x: float, y: float, r: float) -> Storm:
        """Starts a storm now and schedules the next one after it ends."""
        da = self.rng.range(0, math.pi * 2)
        st = Storm(
            id=self._next_id,
            x=x,
            y=y,
            vx=math.cos(da) * STORMS["drift"],
            vy=math.sin(da) * STORMS["drift"],
            r=r,
            age=0,
            life=js_round(STORMS["duration"] * TICK_RATE),
        )
        self._next_id += 1
        self.storms.append(st)
        self.next_storm_tick = self.tick + st.life + js_round(self.rng.range(*STORMS["interval"]) * TICK_RATE)
        return st

    # ---------- the Apex creature ----------

    def _update_apex(self) -> None:
        """Warns, spawns, ends (slain or gone) and reschedules the Apex."""
        a = self.apex
        if a is not None:
            hx, hy = a.trail[0]
            if a.mass < self.apex_base * AP["slainFrac"]:
                # slain: the biter who took the most gets the kill; its body becomes a feast
                top: Snake | None = None
                top_amt = 0.0
                for id_, amt in self._apex_bites.items():
                    b = self.get_snake(id_)
                    if b is not None and b.alive and amt > top_amt:
                        top, top_amt = b, amt
                self.kill_snake(a, top, "body", AP["feastRatio"])
                self._emit({"type": "apex", "phase": "slain", "id": a.id, "x": hx, "y": hy, "by": top.id if top else None})
                self._end_apex()
            elif self.tick >= self.apex_until:
                # it returns to the deep, leaving nothing behind
                a.alive = False
                self._emit(
                    {
                        "type": "death",
                        "id": a.id,
                        "killer": None,
                        "x": hx,
                        "y": hy,
                        "mass": a.mass,
                        "skin": a.skin,
                        "cause": "left",
                    }
                )
                self._emit({"type": "apex", "phase": "leave", "id": a.id, "x": hx, "y": hy, "by": None})
                self._end_apex()
            return
        if not self._apex_warned and self.tick >= self.next_apex_tick - js_round(AP["warning"] * TICK_RATE):
            self._apex_warned = True
            self._apex_angle = self.rng.range(0, math.pi * 2)
            x, y = math.cos(self._apex_angle) * R * 0.8, math.sin(self._apex_angle) * R * 0.8
            self._emit({"type": "apex", "phase": "warn", "id": 0, "x": x, "y": y, "by": None})
        if self.tick >= self.next_apex_tick:
            self.spawn_apex(self._apex_angle)

    def _end_apex(self) -> None:
        self.apex = None
        self._apex_bites.clear()
        self._apex_warned = False
        self.next_apex_tick = self.tick + js_round(self.rng.range(*AP["interval"]) * TICK_RATE)

    def spawn_apex(self, angle: float) -> Snake:
        """The Apex rises at the rim (polar angle `angle`), coiled along it, and turns inward."""
        a = self.spawn_snake(AP["name"], AP["skin"], False, AP["mass"], TITAN)
        a.apex = True
        a.shield_ticks = 0
        rho = R * 0.8
        step = S["baseSpeed"] * AP["speed"] * DT
        n = math.ceil(length_for(AP["mass"]) / step) + 1
        a.trail = []
        for i in range(n):
            t = angle - (i * step) / rho
            a.trail.append([math.cos(t) * rho, math.sin(t) * rho])
        a.trail_len = (n - 1) * step
        a.prev_x, a.prev_y = a.trail[0]
        a.angle = a.target_angle = wrap_angle(angle + math.pi / 2 + 0.7)
        self.apex = a
        self.apex_base = a.mass
        self.apex_until = self.tick + js_round(AP["duration"] * TICK_RATE)
        self._apex_warned = True
        self._apex_bites.clear()
        self._emit({"type": "apex", "phase": "spawn", "id": a.id, "x": a.trail[0][0], "y": a.trail[0][1], "by": None})
        return a

    def _steer_apex(self) -> None:
        """Hunts the nearest serpent in sight, otherwise patrols; always turns back from the rim."""
        a = self.apex
        if a is None or not a.alive or (self.tick + a.id) % 5 != 0:
            return
        hx, hy = a.trail[0]
        prey: Snake | None = None
        best = AP["sight"]
        for s in self.snakes:
            if not s.alive or s is a or s.shield_ticks > 0:
                continue
            d = math.hypot(s.trail[0][0] - hx, s.trail[0][1] - hy)
            if d < best:
                best, prey = d, s
        if prey is not None:
            ta = math.atan2(prey.trail[0][1] - hy, prey.trail[0][0] - hx)
        else:
            ta = math.atan2(-hy, -hx) + 0.9 * math.sin(self.tick / 80)
        dc = math.hypot(hx, hy)
        if dc > R * 0.72:
            w = min(1, (dc - R * 0.72) / (R * 0.12))
            ta += wrap_angle(math.atan2(-hy, -hx) - ta) * w
        a.target_angle = wrap_angle(ta)

    def _move_apex(self, s: Snake) -> None:
        """The Apex ignores terrain: it neither boosts, burns, slows, swirls nor warps."""
        hx, hy = s.trail[0]
        s.prev_x, s.prev_y = hx, hy
        max_turn = turn_rate_for(s.mass) * DT * AP["turnMult"]
        d = wrap_angle(s.target_angle - s.angle)
        s.angle = wrap_angle(s.angle + max(-max_turn, min(max_turn, d)))
        step = S["baseSpeed"] * AP["speed"] * DT
        s.trail.insert(0, [hx + math.cos(s.angle) * step, hy + math.sin(s.angle) * step])
        s.trail_len += step
        s.boosting = False
        self._trim_trail(s)

    def _bite(self, s: Snake, a: Snake) -> None:
        """A bite out of the Apex's tail: it shrinks, the biter grows."""
        if s.bite_cd > 0:
            return
        s.bite_cd = js_round(AP["biteCooldown"] * TICK_RATE)
        amount = self.apex_base * AP["bite"]
        a.mass -= amount
        s.mass += amount * AP["reward"]
        self._apex_bites[s.id] = self._apex_bites.get(s.id, 0.0) + amount
        hx, hy = s.trail[0]
        self._emit({"type": "bite", "id": s.id, "apex": a.id, "x": hx, "y": hy, "left": a.mass / self.apex_base})

    def _spawn_fragments(self) -> None:
        """Keeps a few rare mutation fragments in the arena, often inside storms."""
        rng = self.rng
        if self._fragments >= MUTATIONS["fragments"] or rng.next() >= MUTATIONS["spawnChance"]:
            return
        st = self.storms[0] if self.storms else None
        if st is not None and rng.next() < MUTATIONS["inStormChance"]:
            a = rng.range(0, math.pi * 2)
            d = math.sqrt(rng.next()) * st.r * 0.8
            x, y = st.x + math.cos(a) * d, st.y + math.sin(a) * d
        else:
            a = rng.range(0, math.pi * 2)
            d = math.sqrt(rng.next()) * (R - 80)
            x, y = math.cos(a) * d, math.sin(a) * d
        self.spawn_food(x, y, MUTATIONS["fragmentValue"], MUTATIONS["color"], MUTATIONS["fragmentRadius"], FOOD_FRAGMENT)

    def _handle_upgrade(self, s: Snake) -> None:
        pick = s.pick_input
        s.pick_input = -1
        if 0 <= pick < len(s.offer):
            up = s.offer[pick]
            s.ups[up] += 1
            s.offer = []
            self._emit({"type": "upgrade", "id": s.id, "up": up})
        if not s.offer and s.offers_queued > 0:
            s.offers_queued -= 1
            s.offer = self._roll_offer(s)

    def _roll_offer(self, s: Snake) -> list[int]:
        """Up to UPGRADE_CHOICES distinct upgrades that are not maxed (partial Fisher-Yates)."""
        pool = [u["id"] for u in UPGRADES if s.ups[u["id"]] < u["max"]]
        n = min(UPGRADE_CHOICES, len(pool))
        for i in range(n):
            j = self.rng.int(i, len(pool) - 1)
            pool[i], pool[j] = pool[j], pool[i]
        return pool[:n]

    def _trigger_ability(self, s: Snake) -> None:
        if s.ability_cd > 0:
            s.ability_cd -= 1
        if s.ability_input and s.ability_cd == 0 and s.ability_ticks == 0:
            c = class_of(s.cls)
            s.ability_ticks = js_round(c["duration"] * TICK_RATE)
            s.ability_cd = js_round(c["cooldown"] * TICK_RATE * (1 - upgrade_bonus(s.ups, "cooldown")))
            if s.cls == STORM:
                s.surge = True
            self._emit({"type": "ability", "id": s.id, "cls": s.cls})
        s.ability_input = False

    def _siphon(self, alive: list[Snake]) -> None:
        """Venom's Corrode: drains rivals near its head and absorbs part of it."""
        c = class_of(VENOM)
        for v in alive:
            if not is_active(v, VENOM):
                continue
            hx, hy = v.trail[0]
            for o in alive:
                if o is v or o.shield_ticks > 0 or phased(o):
                    continue
                ox, oy = o.trail[0]
                if math.hypot(ox - hx, oy - hy) > c["radius"]:
                    continue
                d = o.mass * c["drainPerSec"] * DT
                if o.mass - d < S["startMass"]:
                    continue
                o.mass -= d
                v.mass += d * c["siphonRatio"]

    def _move_snake(self, s: Snake) -> None:
        head = s.trail[0]
        s.prev_x, s.prev_y = head[0], head[1]
        max_turn = turn_rate_for(s.mass) * DT * (1 + class_of(VIPER)["turnBonus"] if s.cls == VIPER else 1)
        max_turn *= 1 + upgrade_bonus(s.ups, "turn")
        d = wrap_angle(s.target_angle - s.angle)
        s.angle = wrap_angle(s.angle + max(-max_turn, min(max_turn, d)))
        wp = inside(self.terrain.whirlpools, head[0], head[1])
        if wp is not None:
            swirl = TC["whirlpools"]["swirl"] * DT * (1 - math.hypot(head[0] - wp.x, head[1] - wp.y) / wp.r)
            s.angle = wrap_angle(s.angle + swirl)

        dash = is_active(s, VIPER)
        s.boosting = not dash and s.boost_input and s.mass > S["boostMinMass"]
        speed = S["baseSpeed"] * (class_of(VIPER)["speedMult"] if dash else S["boostMultiplier"] if s.boosting else 1)
        dash_mut = MUTATIONS["kinds"][PHASE_DASH]["speedMult"] if s.mut_active == PHASE_DASH and s.mut_ticks > 0 else 1
        thorn = TC["thorns"]["slow"] if inside(self.terrain.thorns, head[0], head[1]) is not None else 1
        step = speed * DT * (1 + upgrade_bonus(s.ups, "speed")) * dash_mut * thorn
        s.trail.insert(0, [head[0] + math.cos(s.angle) * step, head[1] + math.sin(s.angle) * step])
        s.trail_len += step

        if s.boosting:
            drain = (S["boostDrainBase"] + s.mass * S["boostDrainPerMass"]) * DT
            if s.cls == TITAN:
                drain *= class_of(TITAN)["boostDrainMult"]
            drain *= 1 - upgrade_bonus(s.ups, "drain")
            s.mass = max(S["boostMinMass"] * 0.9, s.mass - drain)
            s.drop_acc += drain * F["boostDropRatio"]
            if s.drop_acc >= 1:
                tail = s.trail[-1]
                v = math.floor(s.drop_acc)
                s.drop_acc -= v
                colors = SKIN_COLORS[s.skin] if 0 <= s.skin < len(SKIN_COLORS) else SKIN_COLORS[0]
                self.spawn_food(
                    tail[0] + self.rng.range(-6, 6),
                    tail[1] + self.rng.range(-6, 6),
                    v,
                    colors[self.rng.int(0, len(colors) - 1)],
                )
        self._trim_trail(s)
        nx, ny = s.trail[0]
        if s.shield_ticks <= 0 and inside(self.terrain.lava, nx, ny) is not None:
            s.mass -= s.mass * TC["lava"]["burnPerSec"] * DT
        if s.portal_cd > 0:
            s.portal_cd -= 1
        else:
            gate = inside(self.terrain.portals, nx, ny)
            if gate is not None:
                self._warp(s, self.terrain.portals[gate.to])

    def _warp(self, s: Snake, exit_gate: Disc) -> None:
        """Portal jump: the serpent re-emerges from the linked gate, body laid out behind it."""
        x0, y0 = s.trail[0]
        out = exit_gate.r + radius_for(s.mass) + 12
        ca, sa = math.cos(s.angle), math.sin(s.angle)
        hx = exit_gate.x + ca * out
        hy = exit_gate.y + sa * out
        step = S["baseSpeed"] * DT
        n = max(2, math.ceil(s.trail_len / step) + 1)
        s.trail = [[hx - ca * step * i, hy - sa * step * i] for i in range(n)]
        s.trail_len = (n - 1) * step
        s.prev_x, s.prev_y = hx, hy
        s.portal_cd = js_round(TC["portals"]["cooldown"] * TICK_RATE)
        s.warp_tick = self.tick
        self._emit({"type": "warp", "id": s.id, "x0": x0, "y0": y0, "x1": hx, "y1": hy})

    def _trim_trail(self, s: Snake) -> None:
        target = length_for(s.mass)
        t = s.trail
        while len(t) > 2:
            a, b = t[-1], t[-2]
            seg = math.hypot(a[0] - b[0], a[1] - b[1])
            if s.trail_len - seg < target:
                break
            t.pop()
            s.trail_len -= seg

    def _rebuild_body_hash(self, alive: list[Snake]) -> None:
        bh = self.body_hash
        bh.clear()
        for s in alive:
            if s.shield_ticks > 0 or phased(s):
                continue
            stride = max(1, math.floor(radius_for(s.mass) / 14))
            trail = s.trail
            for i in range(0, len(trail), stride):
                p = trail[i]
                bh.insert(p[0], p[1], BodyRef(s, i, p[0], p[1]))

    def _check_collision(self, s: Snake) -> tuple[Snake | None, Cause] | None:
        self._bite_hit = None
        if s.apex:
            return None  # nothing can crash the Apex: it can only be bitten down
        hx, hy = s.trail[0]
        r = radius_for(s.mass)
        if math.hypot(hx, hy) + r * 0.5 > R:
            return (None, "wall")
        if inside(self.terrain.pillars, hx, hy, r * 0.5) is not None:
            return (None, "pillar")
        if s.mass <= TC["lava"]["lethalMass"] and inside(self.terrain.lava, hx, hy) is not None:
            return (None, "lava")
        if phased(s):
            return None  # phased: passes through bodies
        result: tuple[Snake | None, Cause] | None = None
        best_d = math.inf
        cf = S["collisionFactor"]
        for ref in self.body_hash.query(hx, hy, r + S["radiusMax"]):
            if ref.snake is s:
                continue
            o_r = radius_for(ref.snake.mass)
            lim = (r + o_r) * cf
            dx, dy = ref.x - hx, ref.y - hy
            dd = dx * dx + dy * dy
            if dd >= lim * lim:
                continue
            if ref.snake.apex and ref.idx >= len(ref.snake.trail) * (1 - AP["tailFrac"]):
                self._bite_hit = ref.snake  # the tail is the Apex's weak point: biting it is safe
                continue
            if dd < best_d:
                best_d = dd
                head_zone = max(2, math.ceil(o_r / 10))
                result = (ref.snake, "head" if ref.idx < head_zone else "body")
        return result

    def _eat(self, s: Snake) -> None:
        hx, hy = s.trail[0]
        r = radius_for(s.mass)
        storm_mult = class_of(STORM)["magnetMult"] if s.cls == STORM else 1
        reach = r + magnet_for(r) * storm_mult * (1 + upgrade_bonus(s.ups, "magnet"))
        if s.surge:
            reach = max(reach, class_of(STORM)["surgeRadius"])
            s.surge = False
        eaten = []
        for f in self.query_food(hx, hy, reach + F["maxRadius"]):
            dx, dy = f.x - hx, f.y - hy
            lim = reach + f.r
            if dx * dx + dy * dy < lim * lim:
                eaten.append(f)
        worth = 1 + upgrade_bonus(s.ups, "food")
        for f in eaten:
            self.remove_food(f)
            s.mass += f.value * worth
            s.stats.food_eaten += f.value
            if f.kind == FOOD_FRAGMENT:
                s.mut = self.rng.int(0, len(MUTATIONS["kinds"]) - 1)
                s.mut_hold = js_round(MUTATIONS["hold"] * TICK_RATE)
                self._emit({"type": "mutation", "id": s.id, "kind": s.mut})
            self._emit({"type": "eat", "id": s.id, "x": f.x, "y": f.y, "value": f.value, "color": f.color, "foodId": f.id})
        if s.mass > s.stats.max_mass:
            s.stats.max_mass = s.mass
        st = stage_for(s.mass)
        if st > s.peak_stage:
            s.offers_queued += st - s.peak_stage
            s.peak_stage = st
        if st > s.stage:
            self._emit({"type": "evolve", "id": s.id, "stage": st})
        s.stage = st

    def kill_snake(self, s: Snake, killer: Snake | None, cause: Cause, food_ratio: float | None = None) -> None:
        if not s.alive:
            return
        s.alive = False
        hx, hy = s.trail[0]
        credited = killer if killer is not None and killer is not s else None
        if credited is not None:
            credited.kills += 1
        self._emit(
            {
                "type": "death",
                "id": s.id,
                "killer": credited.id if credited else None,
                "x": hx,
                "y": hy,
                "mass": s.mass,
                "skin": s.skin,
                "cause": cause,
            }
        )
        venom_kill = credited is not None and credited.cls == VENOM
        if food_ratio is None:
            food_ratio = class_of(VENOM)["killFoodRatio"] if venom_kill else F["deathFoodRatio"]
        total = s.mass * food_ratio
        colors = SKIN_COLORS[s.skin] if 0 <= s.skin < len(SKIN_COLORS) else SKIN_COLORS[0]
        r = radius_for(s.mass)
        stride = max(1, math.floor(r / 8))
        pieces = max(1, math.ceil(len(s.trail) / stride))
        per = total / pieces
        rng = self.rng
        for i in range(0, len(s.trail), stride):
            px, py = s.trail[i]
            v = max(1, math.floor(per * rng.range(0.7, 1.3) + 0.5))  # JS Math.round
            fx = px + rng.range(-r * 0.6, r * 0.6)
            fy = py + rng.range(-r * 0.6, r * 0.6)
            if math.hypot(fx, fy) > R - 10:
                continue
            self.spawn_food(fx, fy, v, colors[(i // stride) % len(colors)], min(16, 5 + math.sqrt(v) * 2.2))

    def remove_snake(self, id_: int) -> None:
        self.snakes = [s for s in self.snakes if s.id != id_]

    def _update_ranks(self) -> None:
        for i, s in enumerate(self.leaderboard()):
            if i + 1 < s.stats.best_rank:
                s.stats.best_rank = i + 1

    def leaderboard(self) -> list[Snake]:
        return sorted((s for s in self.snakes if s.alive and not s.apex), key=lambda s: (-s.mass, s.id))


def is_active(s: Snake, cls: int) -> bool:
    return s.cls == cls and s.ability_ticks > 0


def phased(s: Snake) -> bool:
    """Passes through bodies (Phantom Phase or the Phase Dash mutation)."""
    return is_active(s, PHANTOM) or (s.mut_active == PHASE_DASH and s.mut_ticks > 0)


def body_proof(s: Snake) -> bool:
    """Survives body crashes (Titan Bulwark or Reinforced Scales)."""
    return is_active(s, TITAN) or (s.mut_active == REINFORCED and s.mut_ticks > 0)
