"""Energy storms and mutations: same scenarios as frontend/src/game/sim/storms.test.ts."""

import math

from app.sim.config import DT, ENERGY_BURST, MUTATIONS, PHASE_DASH, REINFORCED, STORMS, TICK_RATE, TITAN, S, length_for
from app.sim.terrain import NO_TERRAIN
from app.sim.world import FOOD_CRYSTAL, FOOD_FRAGMENT, Snake, World, js_round, phased

T = TICK_RATE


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


def quiet() -> World:
    w = World(9, food_target=0, terrain=NO_TERRAIN)
    w.next_storm_tick = math.inf
    return w


def steps(w: World, n: int) -> None:
    for _ in range(n):
        w.step()


def test_js_round_matches_javascript():
    assert [js_round(x) for x in (0.5, 1.5, 2.5, -0.5, 2.4)] == [1, 2, 3, 0, 2]


def test_storm_lifecycle():
    w = World(9)
    assert STORMS["firstDelay"][0] * T <= w.next_storm_tick <= STORMS["firstDelay"][1] * T
    w.tick = int(w.next_storm_tick)
    w.step()
    assert len(w.storms) == 1
    st = w.storms[0]
    assert st.r >= STORMS["radius"][0]
    assert w.next_storm_tick > w.tick + st.life - 2
    steps(w, st.life)
    assert w.storms == []


def test_storm_drains_inside_after_warmup():
    w = quiet()
    st = w.spawn_storm(0, 0, 900)
    st.vx = st.vy = 0
    inside = w.spawn_snake("in", 0, False, 200, TITAN)
    outside = w.spawn_snake("out", 1, False, 200, TITAN)
    place(inside, -600, 0, 0)
    place(outside, 0, 1800, 0)
    steps(w, STORMS["warmup"] * T - 1)
    assert inside.mass == 200
    steps(w, T)
    assert inside.mass < 200 and outside.mass == 200
    tiny = w.spawn_snake("tiny", 2, False, S["startMass"], TITAN)
    place(tiny, 0, -100, math.pi)
    steps(w, 5)
    assert tiny.mass == S["startMass"]


def test_storm_crystals_inside_and_capped():
    w = quiet()
    st = w.spawn_storm(1000, 0, 450)
    st.vx = st.vy = 0
    steps(w, STORMS["warmup"] * T + 200)
    crystals = [f for f in w.food.values() if f.kind == FOOD_CRYSTAL]
    assert len(crystals) == min(STORMS["foodCap"], 200 * STORMS["foodPerTick"] + STORMS["foodPerTick"])
    for f in crystals:
        assert math.hypot(f.x - st.x, f.y - st.y) <= st.r
        assert f.value >= STORMS["foodValue"][0]


def with_mutation(kind: int) -> tuple[World, Snake]:
    w = quiet()
    s = w.spawn_snake("m", 0, False, 60, TITAN)
    place(s, 0, 0, 0)
    s.mut = kind
    s.mut_hold = MUTATIONS["hold"] * T
    return w, s


def test_fragment_grants_and_mutation_expires():
    w = quiet()
    s = w.spawn_snake("m", 0, False, 60, TITAN)
    place(s, 0, 0, 0)
    w.spawn_food(s.trail[0][0] + 5, 0, MUTATIONS["fragmentValue"], MUTATIONS["color"], 11, FOOD_FRAGMENT)
    w.step()
    assert s.mut >= 0
    assert any(e["type"] == "mutation" and e["id"] == s.id for e in w.events)

    w, s = with_mutation(REINFORCED)
    s.mut_hold = 5
    steps(w, 4)
    assert s.mut == REINFORCED
    w.step()
    assert s.mut == -1


def test_fragments_fill_up():
    w = quiet()
    steps(w, 3000)
    assert sum(1 for f in w.food.values() if f.kind == FOOD_FRAGMENT) == MUTATIONS["fragments"]


def crash_into_wall(kind: int, cls: int) -> Snake:
    w, s = with_mutation(kind)
    s.cls = cls
    wall = w.spawn_snake("wall", 1, False, 400, TITAN)
    place(wall, 300, 60, 0)
    place(s, wall.trail[len(wall.trail) // 2][0], 30, math.pi / 2)
    s.mut_input = True
    w.step()
    if kind == PHASE_DASH:
        assert phased(s)
    steps(w, 8)
    return s


def test_phase_dash_and_reinforced_scales():
    assert crash_into_wall(PHASE_DASH, TITAN).alive
    assert crash_into_wall(REINFORCED, 0).alive


def test_energy_burst():
    w, s = with_mutation(ENERGY_BURST)
    near = w.spawn_snake("near", 1, False, 300, TITAN)
    far = w.spawn_snake("far", 2, False, 300, TITAN)
    place(near, 0, 150, 0)
    place(far, 0, 1500, 0)
    s.mut_input = True
    w.step()
    assert abs(near.mass - 300 * (1 - MUTATIONS["kinds"][ENERGY_BURST]["ratio"])) < 0.5
    assert far.mass == 300
    assert len(w.food) > 0 and s.mut == -1
