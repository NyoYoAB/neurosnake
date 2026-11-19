"""Biome terrain: same scenarios as frontend/src/game/sim/terrain.test.ts (same layout, same rules)."""

import math

from app.sim.config import CONFIG, DT, WORLD_RADIUS, S, length_for, radius_for
from app.sim.terrain import ABYSS, CORE, CRYSTAL, JUNGLE, TERRAIN, VOLCANIC, Disc, biome_index, inside
from app.sim.world import Snake, World

TC = CONFIG["terrain"]


def world() -> World:
    w = World(21, food_target=0)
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
    s.angle = s.target_angle = angle
    s.shield_ticks = 0


def test_layout_matches_the_typescript_reference():
    t = TERRAIN
    assert [len(t.pillars), len(t.lava), len(t.thorns), len(t.whirlpools)] == [22, 9, 12, 7]
    assert (t.pillars[0].x, t.pillars[0].y, t.pillars[0].r) == (276.6, 1546.1, 61.3)
    assert (t.whirlpools[2].x, t.whirlpools[2].y, t.whirlpools[2].r) == (694.9, -1869, 181.1)
    total = sum(d.x * 3 + d.y * 7 + d.r for d in t.pillars + t.lava + t.thorns + t.whirlpools)
    assert abs(total - 255087.2) < 1e-6


def test_hazards_in_their_biome_and_apart():
    groups: list[tuple[list[Disc], int]] = [
        (TERRAIN.pillars, CRYSTAL),
        (TERRAIN.lava, VOLCANIC),
        (TERRAIN.thorns, JUNGLE),
        (TERRAIN.whirlpools, ABYSS),
    ]
    for g, biome in groups:
        assert all(biome_index(d.x, d.y) == biome for d in g)
    items = TERRAIN.portals + [d for g, _ in groups for d in g]
    for i, a in enumerate(items):
        assert math.hypot(a.x, a.y) + a.r < WORLD_RADIUS * 0.9 + 1
        for b in items[i + 1 :]:
            assert math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r + TC["minGap"] - 0.2
    for i, p in enumerate(TERRAIN.portals):
        assert TERRAIN.portals[p.to].to == i
    assert biome_index(0, 0) == CORE


def test_pillar_kills_even_while_phased():
    w = world()
    p = TERRAIN.pillars[0]
    s = w.spawn_snake("a", 0, False, 40, 1)
    place(s, p.x - p.r - 40, p.y, 0)
    s.ability_input = True
    cause = ""
    for _ in range(10):
        if not s.alive:
            break
        w.step()
        for e in w.events:
            if e["type"] == "death" and e["id"] == s.id:
                cause = e["cause"]
    assert not s.alive and cause == "pillar"


def test_lava_burns_and_kills_small():
    w = world()
    lv = TERRAIN.lava[0]
    big = w.spawn_snake("big", 0, False, 300, 2)
    place(big, lv.x, lv.y, 0)
    w.step()
    assert big.alive and big.mass < 300
    small = w.spawn_snake("small", 1, False, S["startMass"], 2)
    place(small, lv.x, lv.y + 10, math.pi)
    w.step()
    assert not small.alive


def test_thorns_and_whirlpools():
    w = world()
    t = TERRAIN.thorns[0]
    s = w.spawn_snake("a", 0, False, 40, 2)
    place(s, t.x, t.y, 0)
    x0 = s.trail[0][0]
    w.step()
    assert math.isclose(s.trail[0][0] - x0, S["baseSpeed"] * DT * TC["thorns"]["slow"], rel_tol=1e-9)

    w = world()
    wp = TERRAIN.whirlpools[0]
    s = w.spawn_snake("a", 0, False, 40, 2)
    place(s, wp.x - wp.r * 0.3, wp.y, 0)
    w.step()
    assert s.angle > 0.01


def test_portal_jump_and_cooldown():
    w = world()
    gate = TERRAIN.portals[0]
    exit_gate = TERRAIN.portals[gate.to]
    s = w.spawn_snake("a", 0, False, 80, 2)
    place(s, gate.x - gate.r - 5, gate.y, 0)
    length = s.trail_len
    for _ in range(4):
        if s.warp_tick >= 0:
            break
        w.step()
    assert s.warp_tick >= 0
    hx, hy = s.trail[0]
    assert math.hypot(hx - exit_gate.x, hy - exit_gate.y) < exit_gate.r + radius_for(s.mass) + 40
    assert s.trail_len >= length - 15
    assert any(e["type"] == "warp" and e["id"] == s.id for e in w.events)
    s.angle = s.target_angle = s.angle + math.pi
    jumped = s.warp_tick
    for _ in range(8):
        w.step()
    assert s.warp_tick == jumped


def test_spawn_and_food_avoid_hazards():
    w = World(5)
    for i in range(150):
        s = w.spawn_snake(f"s{i}", 0, True)
        hx, hy = s.trail[0]
        for items in (TERRAIN.pillars, TERRAIN.lava, TERRAIN.portals):
            assert inside(items, hx, hy, 60) is None
        w.snakes.remove(s)
    assert all(inside(TERRAIN.pillars, f.x, f.y) is None for f in w.food.values())
