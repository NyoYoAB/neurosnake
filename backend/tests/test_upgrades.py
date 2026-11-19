"""Evolution upgrades: same scenarios as frontend/src/game/sim/upgrades.test.ts."""

import math

from app.sim.config import DT, STAGES, UPGRADE_CHOICES, UPGRADES, S, length_for
from app.sim.terrain import NO_TERRAIN
from app.sim.world import Snake, World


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


def uid(key: str) -> int:
    return next(u["id"] for u in UPGRADES if u["key"] == key)


HUNTER = STAGES[1]["mass"]


def evolve(w: World, s: Snake, to: float = HUNTER) -> None:
    s.mass = to - 1
    w.spawn_food(s.trail[0][0], s.trail[0][1], 3)
    w.step()
    w.step()


def fresh(mass: float | None = None, cls: int = 0) -> tuple[World, Snake]:
    w = World(5, food_target=0, terrain=NO_TERRAIN)
    s = w.spawn_snake("a", 0, False, mass, cls)
    place(s, 0, 0, 0)
    return w, s


def test_offer_on_new_stage_and_pick():
    w, s = fresh()
    assert s.offer == []
    evolve(w, s)
    assert s.stage == 2
    assert len(s.offer) == UPGRADE_CHOICES == len(set(s.offer))
    chosen = s.offer[1]
    s.pick_input = 1
    w.step()
    assert s.ups[chosen] == 1 and s.offer == []
    assert {"type": "upgrade", "id": s.id, "up": chosen} in w.events
    s.pick_input = 0
    w.step()
    assert sum(s.ups) == 1


def test_stage_rewarded_once_per_life():
    w, s = fresh()
    evolve(w, s)
    s.pick_input = 0
    w.step()
    s.mass = HUNTER - 20
    w.step()
    evolve(w, s)
    assert s.offer == []


def test_skipped_stages_queue_offers():
    w, s = fresh()
    evolve(w, s, STAGES[3]["mass"])
    picks = 0
    while s.offer and picks < 10:
        s.pick_input = 0
        w.step()
        picks += 1
    assert picks == 3 and sum(s.ups) == 3


def test_maxed_upgrades_never_offered():
    w, s = fresh()
    for u in UPGRADES:
        s.ups[u["id"]] = u["max"]
    s.ups[uid("swift")] = 0
    evolve(w, s)
    assert s.offer == [uid("swift")]


def test_effects():
    w = World(5, food_target=0, terrain=NO_TERRAIN)
    a = w.spawn_snake("a", 0, False, 50, 2)
    b = w.spawn_snake("b", 1, False, 50, 2)
    place(a, 0, 0, 0)
    place(b, 0, 800, 0)
    a.ups[uid("swift")] = 2
    w.step()
    base = S["baseSpeed"] * DT
    assert math.isclose(b.trail[0][0], base, rel_tol=1e-9)
    assert math.isclose(a.trail[0][0], base * 1.16, rel_tol=1e-9)

    def head_on(scales: int) -> tuple[bool, bool]:
        w = World(5, food_target=0, terrain=NO_TERRAIN)
        big = w.spawn_snake("big", 0, False, 108, 2)
        small = w.spawn_snake("small", 1, False, 100, 2)
        place(big, 0, 0, 0)
        place(small, 30, 0, math.pi)
        small.ups[uid("scales")] = scales
        w.step()
        return small.alive, big.alive

    assert head_on(0) == (False, True)
    assert head_on(1) == (True, False)

    w, s = fresh(30, 2)
    s.ups[uid("glutton")] = 2
    w.spawn_food(s.trail[0][0] + 5, 0, 10)
    w.step()
    assert math.isclose(s.mass, 30 + 10 * 1.24, rel_tol=1e-9)
