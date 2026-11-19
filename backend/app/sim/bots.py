"""Deterministic algorithmic opponents (mirrors ``frontend/src/game/sim/bots.ts``).

No learning and no external services: each bot scores a fan of candidate headings by
food attraction, danger (bodies and the arena wall) and hunting opportunity.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .config import (
    ENERGY_BURST,
    MUTATIONS,
    PHANTOM,
    PHASE_DASH,
    REINFORCED,
    STORM,
    TITAN,
    VENOM,
    VIPER,
    WORLD_RADIUS,
    class_of,
    radius_for,
)
from .rng import Rng, wrap_angle
from .world import Snake, World

R = WORLD_RADIUS
FAN = (-1.5, -1.05, -0.65, -0.3, 0.0, 0.3, 0.65, 1.05, 1.5)


@dataclass(slots=True)
class BotBrain:
    aggression: float
    caution: float
    think: int
    wander: float
    boost_ticks: int = 0
    goal_angle: float = 0.0


def make_brain(rng: Rng, skill: float | None = None) -> BotBrain:
    if skill is None:
        skill = rng.next()
    return BotBrain(
        aggression=0.25 + rng.next() * 0.75,
        caution=0.6 + rng.next() * 0.8,
        think=1 if skill > 0.66 else 2 if skill > 0.33 else 3,
        wander=rng.range(-math.pi, math.pi),
    )


def _near_hazards(world: World, x: float, y: float, rng_: float) -> list[tuple[float, float, float, float]]:
    """Terrain hazards near a point as (x, y, effective radius, fear weight)."""
    t = world.terrain
    out: list[tuple[float, float, float, float]] = []
    for items, margin, w in ((t.pillars, 30, 2), (t.lava, 0, 1.2), (t.whirlpools, 0, 0.5)):
        for d in items:
            if math.hypot(d.x - x, d.y - y) < d.r + rng_:
                out.append((d.x, d.y, d.r + margin, w))
    return out


def _danger_along(world: World, me: Snake, angle: float, reach: float, r: float, hz: list[tuple[float, float, float, float]]) -> float:
    hx, hy = me.trail[0]
    danger = 0.0
    ca, sa = math.cos(angle), math.sin(angle)
    for frac in (0.35, 0.7, 1.0):
        px = hx + ca * reach * frac
        py = hy + sa * reach * frac
        for zx, zy, zr, zw in hz:
            lim = zr + r
            dd = math.hypot(zx - px, zy - py)
            if dd < lim:
                danger += ((lim - dd) / lim) * (zw / frac)
        wall_gap = R - math.hypot(px, py)
        if wall_gap < r * 2 + 30:
            danger += (r * 2 + 30 - wall_gap) / 10 / frac
        for ref in world.body_hash.query(px, py, r + 50):
            if ref.snake is me:
                continue
            d = math.hypot(ref.x - px, ref.y - py)
            lim = r + radius_for(ref.snake.mass) + 26
            if d < lim:
                danger += ((lim - d) / lim) * (1.6 / frac)
    return danger


def bot_think(world: World, me: Snake, brain: BotBrain) -> None:
    if (world.tick + me.id) % brain.think != 0:
        return
    hx, hy = me.trail[0]
    r = radius_for(me.mass)
    rng = world.rng

    goal: float | None = None
    best_food = 0.0
    food_near = 0
    surge_r2 = class_of(STORM)["surgeRadius"] ** 2
    for f in world.query_food(hx, hy, 360):
        dx, dy = f.x - hx, f.y - hy
        if dx * dx + dy * dy < surge_r2:
            food_near += f.value
        d = math.hypot(dx, dy) + 20
        ang = math.atan2(dy, dx)
        score = (f.value * (1.3 + math.cos(ang - me.angle))) / d
        if score > best_food:
            best_food = score
            goal = ang

    hunting = False
    if me.mass > 30:
        best_prey: Snake | None = None
        best_d = 420 + r * 4
        for o in world.snakes:
            if not o.alive or o is me or o.shield_ticks > 0 or o.mass * 1.25 > me.mass:
                continue
            ox, oy = o.trail[0]
            d = math.hypot(ox - hx, oy - hy)
            if d < best_d:
                best_d = d
                best_prey = o
        if best_prey is not None and rng.next() < brain.aggression:
            ox, oy = best_prey.trail[0]
            lead = 60 + radius_for(best_prey.mass) * 4
            tx = ox + math.cos(best_prey.angle) * lead
            ty = oy + math.sin(best_prey.angle) * lead
            goal = math.atan2(ty - hy, tx - hx)
            hunting = best_d < 260

    if goal is None:
        if rng.next() < 0.02:
            brain.wander = wrap_angle(brain.wander + rng.range(-1, 1))
        to_center = math.atan2(-hy, -hx)
        goal = to_center if math.hypot(hx, hy) > R * 0.7 else brain.wander
    # small serpents flee energy storms; bigger ones dive in for the crystals
    if me.mass < STORM_BRAVE:
        for st in world.storms:
            if math.hypot(hx - st.x, hy - st.y) < st.r + 140:
                goal = math.atan2(hy - st.y, hx - st.x)
                break
    brain.goal_angle = goal

    reach = 70 + r * 3.2 + (60 if me.boosting else 0)
    hz = _near_hazards(world, hx, hy, reach + r + 40)
    best_angle = me.angle
    best_score = -math.inf
    current_danger = 0.0
    for off in FAN:
        a = wrap_angle(me.angle + off)
        danger = _danger_along(world, me, a, reach, r, hz)
        if off == 0:
            current_danger = danger
        score = math.cos(wrap_angle(a - goal)) * 1.2 - danger * brain.caution - abs(off) * 0.08
        if score > best_score:
            best_score = score
            best_angle = a
    direct = _danger_along(world, me, goal, reach, r, hz)
    if direct * brain.caution < 0.05 and 1.2 > best_score:
        best_angle = goal

    me.target_angle = best_angle

    if brain.boost_ticks > 0:
        brain.boost_ticks -= brain.think
    elif me.mass > 35 and hunting and rng.next() < brain.aggression * 0.5:
        brain.boost_ticks = 10 + rng.int(0, 20)
    elif me.mass > 25 and current_danger > 1.2 and rng.next() < 0.25:
        brain.boost_ticks = 6
    me.boost_input = brain.boost_ticks > 0

    # evolution: bots take the first upgrade offered (offers are already random)
    if me.offer:
        me.pick_input = 0

    # class ability: simple situational triggers (only fires when off cooldown)
    if me.ability_cd == 0 and me.ability_ticks == 0:
        if me.cls == VIPER:
            me.ability_input = hunting
        elif me.cls in (PHANTOM, TITAN):
            me.ability_input = current_danger > 1.5
        elif me.cls == STORM:
            me.ability_input = food_near >= 14
        elif me.cls == VENOM:
            vr = class_of(VENOM)["radius"] * 0.8
            me.ability_input = any(
                o.alive and o is not me and math.hypot(o.trail[0][0] - hx, o.trail[0][1] - hy) < vr for o in world.snakes
            )

    # held mutation: use it when it matters
    if me.mut == PHASE_DASH:
        me.mut_input = current_danger > 1.5
    elif me.mut == REINFORCED:
        me.mut_input = current_danger > 1.0
    elif me.mut == ENERGY_BURST:
        br = MUTATIONS["kinds"][ENERGY_BURST]["radius"] * 0.7
        me.mut_input = any(
            o.alive and o is not me and o.mass > 40 and math.hypot(o.trail[0][0] - hx, o.trail[0][1] - hy) < br for o in world.snakes
        )


#: bots at least this heavy are not afraid of storms
STORM_BRAVE = 90
