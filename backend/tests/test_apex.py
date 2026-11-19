"""The Apex creature: same scenarios as frontend/src/game/sim/apex.test.ts."""

import math

from app.sim.config import CONFIG, DT, TICK_RATE, WORLD_RADIUS, S, length_for
from app.sim.terrain import NO_TERRAIN
from app.sim.world import Snake, World

AP = CONFIG["apex"]
T = TICK_RATE
R = WORLD_RADIUS


def world(flat: bool = True) -> World:
    w = World(9, food_target=0, terrain=NO_TERRAIN) if flat else World(9, food_target=0)
    w.next_storm_tick = math.inf
    return w


def place(s: Snake, x: float, y: float, angle: float) -> None:
    step = S["baseSpeed"] * DT
    s.trail = []
    d = 0.0
    while d <= length_for(s.mass) + step:
        s.trail.append([x - math.cos(angle) * d, y - math.sin(angle) * d])
        d += step
    s.trail_len = (len(s.trail) - 1) * step
    s.prev_x, s.prev_y = x, y
    s.angle = s.target_angle = angle
    s.shield_ticks = 0


def events(w: World, kind: str) -> list[dict]:
    return [e for e in w.events if e["type"] == kind]


def on_tail(w: World, a: Snake, mass: float = 40) -> Snake:
    s = w.spawn_snake("biter", 0, False, mass, 2)
    i = len(a.trail) - 4
    p, q = a.trail[i], a.trail[i - 1]
    place(s, p[0], p[1], math.atan2(p[1] - q[1], p[0] - q[0]) + math.pi / 2)
    return s


def test_announced_then_rises_at_the_rim():
    w = world()
    assert AP["firstDelay"][0] * T <= w.next_apex_tick <= AP["firstDelay"][1] * T
    w.next_apex_tick = w.tick + AP["warning"] * T + 10
    me = w.spawn_snake("me", 0, False)
    warned = spawned = False
    for _ in range(AP["warning"] * T + 12):
        w.step()
        warned = warned or any(e["phase"] == "warn" for e in events(w, "apex"))
        spawned = spawned or any(e["phase"] == "spawn" for e in events(w, "apex"))
    assert warned and spawned
    a = w.apex
    assert a is not None and a.apex and not a.is_bot and a.name == AP["name"]
    assert math.hypot(*a.trail[0]) > R * 0.7
    assert a not in w.leaderboard() and me in w.leaderboard()


def test_biting_the_tail_is_safe_once_per_cooldown():
    w = world()
    a = w.spawn_apex(0)
    s = on_tail(w, a)
    w.step()
    assert len(events(w, "bite")) == 1
    assert s.alive
    assert math.isclose(a.mass, AP["mass"] * (1 - AP["bite"]), rel_tol=1e-9)
    assert math.isclose(s.mass, 40 + AP["mass"] * AP["bite"] * AP["reward"], rel_tol=1e-9)
    w.step()
    assert events(w, "bite") == []


def test_body_kills_and_nothing_kills_the_apex():
    w = world()
    a = w.spawn_apex(0)
    s = w.spawn_snake("crash", 0, False, 40, 2)
    p = a.trail[60]
    place(s, p[0], p[1], 0)
    w.step()
    assert not s.alive
    death = next(e for e in events(w, "death") if e["id"] == s.id)
    assert death["killer"] == a.id and death["cause"] == "body"

    t = w.spawn_snake("titan", 1, False, 400, 2)
    hx, hy = a.trail[0]
    place(t, hx + math.cos(a.angle) * 30, hy + math.sin(a.angle) * 30, a.angle + math.pi)
    t.ability_input = True
    w.step()
    w.step()
    assert a.alive


def test_slain_feast_and_kill_credit():
    w = world()
    a = w.spawn_apex(0)
    a.mass = AP["mass"] * AP["slainFrac"] + 1
    w.step()  # its body shrinks to match
    s = on_tail(w, a)
    w.step()
    assert not a.alive and w.apex is None
    assert any(e["phase"] == "slain" and e["id"] == a.id and e["by"] == s.id for e in events(w, "apex"))
    assert s.kills == 1
    assert sum(f.value for f in w.food.values()) > a.mass * AP["feastRatio"] * 0.6
    assert w.next_apex_tick > w.tick + AP["interval"][0] * T - 2


def test_leaves_dropping_nothing():
    w = world()
    a = w.spawn_apex(1)
    w.apex_until = w.tick + 1
    w.step()
    w.step()
    assert not a.alive
    assert any(e["id"] == a.id and e["cause"] == "left" for e in events(w, "death"))
    assert any(e["phase"] == "leave" for e in events(w, "apex"))
    assert len(w.food) == 0


def test_roams_real_terrain_inside_the_arena():
    w = world(flat=False)
    a = w.spawn_apex(2.5)
    max_d = 0.0
    for _ in range(AP["duration"] * T - 2):
        w.step()
        max_d = max(max_d, math.hypot(*a.trail[0]))
    assert a.alive
    assert max_d < R * 0.95
    for _ in range(4):
        w.step()
    assert not a.alive
