"""Class abilities: same scenarios as frontend/src/game/sim/classes.test.ts."""

import math

from app.sim.config import DT, PHANTOM, STORM, TICK_RATE, TITAN, VENOM, VIPER, S, class_of, length_for
from app.sim.terrain import NO_TERRAIN
from app.sim.world import Snake, World, is_active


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


def body_crash(w: World, small_cls: int) -> Snake:
    big = w.spawn_snake("big", 0, False, 400, TITAN)
    place(big, 300, 0, 0)
    small = w.spawn_snake("small", 1, False, 20, small_cls)
    mid = big.trail[len(big.trail) // 2]
    place(small, mid[0], mid[1] - 30, math.pi / 2)
    return small


def test_activation_duration_and_cooldown():
    w = World(3, food_target=0, terrain=NO_TERRAIN)
    s = w.spawn_snake("v", 0, False, 50, VIPER)
    place(s, 0, 0, 0)
    s.ability_input = True
    w.step()
    assert any(e["type"] == "ability" and e["id"] == s.id for e in w.events)
    assert is_active(s, VIPER)
    for _ in range(round(class_of(VIPER)["duration"] * TICK_RATE)):
        w.step()
    assert not is_active(s, VIPER)
    s.ability_input = True
    w.step()
    assert not is_active(s, VIPER) and s.ability_cd > 0


def test_viper_dash():
    w = World(3, food_target=0, terrain=NO_TERRAIN)
    s = w.spawn_snake("v", 0, False, 100, VIPER)
    place(s, 0, 0, 0)
    s.ability_input = s.boost_input = True
    x0 = s.trail[0][0]
    w.step()
    assert math.isclose(s.trail[0][0] - x0, S["baseSpeed"] * class_of(VIPER)["speedMult"] * DT, rel_tol=1e-9)
    assert s.mass == 100


def test_phantom_phases_through_bodies():
    w = World(3, food_target=0, terrain=NO_TERRAIN)
    small = body_crash(w, PHANTOM)
    small.ability_input = True
    for _ in range(10):
        w.step()
    assert small.alive
    w2 = World(3, food_target=0, terrain=NO_TERRAIN)
    small2 = body_crash(w2, PHANTOM)
    for _ in range(10):
        w2.step()
    assert not small2.alive


def test_titan_bulwark():
    w = World(3, food_target=0, terrain=NO_TERRAIN)
    small = body_crash(w, TITAN)
    small.ability_input = True
    for _ in range(10):
        w.step()
    assert small.alive
    w2 = World(3, food_target=0, terrain=NO_TERRAIN)
    giant = w2.spawn_snake("giant", 0, False, 500, VIPER)
    titan = w2.spawn_snake("titan", 1, False, 40, TITAN)
    place(giant, 0, 0, 0)
    place(titan, 30, 0, math.pi)
    titan.ability_input = True
    w2.step()
    assert titan.alive and not giant.alive and titan.kills == 1


def test_storm_surge():
    w = World(3, food_target=0, terrain=NO_TERRAIN)
    s = w.spawn_snake("s", 0, False, 30, STORM)
    place(s, 0, 0, 0)
    near = [w.spawn_food(math.cos(i) * 220, math.sin(i) * 220, 2).id for i in range(12)]
    far = w.spawn_food(1000, 1000, 2).id
    s.ability_input = True
    w.step()
    assert not any(i in w.food for i in near)
    assert far in w.food
    assert s.mass >= 30 + 24


def test_venom_corrode_and_richer_kills():
    w = World(3, food_target=0, terrain=NO_TERRAIN)
    v = w.spawn_snake("v", 0, False, 50, VENOM)
    prey = w.spawn_snake("p", 1, False, 300, VIPER)
    place(v, 0, 0, 0)
    place(prey, 0, 120, 0)
    v.ability_input = True
    for _ in range(20):
        w.step()
    assert prey.mass < 300 and v.mass > 50

    def remains(killer_cls: int) -> int:
        w = World(4, food_target=0, terrain=NO_TERRAIN)
        killer = w.spawn_snake("k", 0, False, 400, killer_cls)
        place(killer, 0, 0, 0)
        victim = w.spawn_snake("x", 1, False, 200, TITAN)
        place(victim, 0, 500, 0)
        w.kill_snake(victim, killer, "body")
        return sum(f.value for f in w.food.values())

    assert remains(VENOM) > remains(VIPER)
