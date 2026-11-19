"""Authoritative arena simulation. Mirrors ``frontend/src/game/sim/world.ts`` rule for rule."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Literal

from .config import (
    DT,
    PHANTOM,
    STORM,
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

R = WORLD_RADIUS
Cause = Literal["body", "head", "wall", "left"]


@dataclass(slots=True)
class Food:
    id: int
    x: float
    y: float
    r: float
    value: int
    color: int
    born: int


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


@dataclass(slots=True)
class BodyRef:
    snake: Snake
    idx: int
    x: float
    y: float


class World:
    def __init__(self, seed: int = 1337, food_target: int | None = None) -> None:
        self.rng = Rng(seed)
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
        for _ in range(self.food_target):
            self.spawn_food()

    # ---------- food ----------
    def spawn_food(
        self,
        x: float | None = None,
        y: float | None = None,
        value: int | None = None,
        color: int | None = None,
        r: float | None = None,
    ) -> Food:
        rng = self.rng
        if x is None or y is None:
            a = rng.range(0, math.pi * 2)
            d = math.sqrt(rng.next()) * (R - 40)
            x = math.cos(a) * d
            y = math.sin(a) * d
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
        )
        self._next_id += 1
        self.food[f.id] = f
        self.food_grid.add(f.id, x, y)
        return f

    def remove_food(self, f: Food) -> None:
        del self.food[f.id]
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

    def _find_spawn_point(self) -> tuple[float, float]:
        best = (0.0, 0.0)
        best_score = math.inf
        for _ in range(24):
            a = self.rng.range(0, math.pi * 2)
            d = math.sqrt(self.rng.next()) * R * 0.78
            p = (math.cos(a) * d, math.sin(a) * d)
            score = 0.0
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
        for s in alive:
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
                if k_dies and killer.shield_ticks <= 0 and killer not in deaths:
                    deaths[killer] = (s, "head")
            elif cause == "wall" or not is_active(s, TITAN):
                deaths[s] = hit

        for s in alive:
            if s not in deaths:
                self._eat(s)

        for s, (killer, cause) in deaths.items():
            self.kill_snake(s, killer, cause)
        for s in alive:
            if s.ability_ticks > 0:
                s.ability_ticks -= 1

        n = 0
        while len(self.food) < self.food_target and n < F["spawnPerTick"]:
            n += 1
            self.spawn_food()

        self._update_ranks()
        self.tick += 1
        self._in_step = False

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
            s.ability_ticks = round(c["duration"] * TICK_RATE)
            s.ability_cd = round(c["cooldown"] * TICK_RATE * (1 - upgrade_bonus(s.ups, "cooldown")))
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
                if o is v or o.shield_ticks > 0 or is_active(o, PHANTOM):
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

        dash = is_active(s, VIPER)
        s.boosting = not dash and s.boost_input and s.mass > S["boostMinMass"]
        speed = S["baseSpeed"] * (class_of(VIPER)["speedMult"] if dash else S["boostMultiplier"] if s.boosting else 1)
        step = speed * DT * (1 + upgrade_bonus(s.ups, "speed"))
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
            if s.shield_ticks > 0 or is_active(s, PHANTOM):
                continue
            stride = max(1, math.floor(radius_for(s.mass) / 14))
            trail = s.trail
            for i in range(0, len(trail), stride):
                p = trail[i]
                bh.insert(p[0], p[1], BodyRef(s, i, p[0], p[1]))

    def _check_collision(self, s: Snake) -> tuple[Snake | None, Cause] | None:
        hx, hy = s.trail[0]
        r = radius_for(s.mass)
        if math.hypot(hx, hy) + r * 0.5 > R:
            return (None, "wall")
        if is_active(s, PHANTOM):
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
            if dd < lim * lim and dd < best_d:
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

    def kill_snake(self, s: Snake, killer: Snake | None, cause: Cause) -> None:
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
        total = s.mass * (class_of(VENOM)["killFoodRatio"] if venom_kill else F["deathFoodRatio"])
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
        return sorted((s for s in self.snakes if s.alive), key=lambda s: (-s.mass, s.id))


def is_active(s: Snake, cls: int) -> bool:
    return s.cls == cls and s.ability_ticks > 0
