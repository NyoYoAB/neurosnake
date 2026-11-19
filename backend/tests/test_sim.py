import math

from app.sim.bots import bot_think, make_brain
from app.sim.config import DT, S, length_for, radius_for, stage_for, turn_rate_for
from app.sim.rng import Rng, wrap_angle
from app.sim.terrain import NO_TERRAIN
from app.sim.world import World


def test_rng_matches_the_typescript_mulberry32():
    # reference values produced by frontend/src/game/sim/rng.ts with seed 42
    r = Rng(42)
    got = [f"{r.next():.12f}" for _ in range(4)]
    assert got == ["0.601103751920", "0.448290558998", "0.852465793490", "0.669734041439"]


def test_formulas():
    assert radius_for(0) == S["radiusBase"]
    assert radius_for(1e9) == S["radiusMax"]
    assert length_for(100) > length_for(10)
    assert turn_rate_for(10000) < turn_rate_for(10)
    assert stage_for(0) == 1 and stage_for(60) == 2 and stage_for(1600) == 5
    assert abs(wrap_angle(3 * math.pi) - math.pi) < 1e-9


def lone_snake(world: World, mass: float = 12):
    s = world.spawn_snake("t", 0, False, mass)
    s.shield_ticks = 0
    return s


def test_movement_and_turn_limit():
    w = World(1, food_target=0, terrain=NO_TERRAIN)
    s = lone_snake(w)
    s.cls = 2  # Titan: no turning bonus
    x0, y0 = s.trail[0]
    s.target_angle = s.angle + math.pi  # ask for a U-turn
    a0 = s.angle
    w.step()
    x1, y1 = s.trail[0]
    assert math.isclose(math.hypot(x1 - x0, y1 - y0), S["baseSpeed"] * DT, rel_tol=1e-9)
    assert abs(wrap_angle(s.angle - a0)) <= turn_rate_for(s.mass) * DT + 1e-9


def test_trail_is_trimmed_to_length():
    w = World(2, food_target=0, terrain=NO_TERRAIN)
    s = lone_snake(w, 100)
    for _ in range(50):
        w.step()
    assert s.trail_len >= length_for(s.mass) - 1
    assert s.trail_len < length_for(s.mass) + S["baseSpeed"] * DT * 2 + 1


def test_boost_drains_and_drops_food():
    w = World(3, food_target=0, terrain=NO_TERRAIN)
    s = lone_snake(w, 200)
    s.boost_input = True
    for _ in range(40):
        w.step()
    assert s.boosting
    assert s.mass < 200
    assert len(w.food) > 0


def test_eating_grows_and_evolves():
    w = World(4, food_target=0, terrain=NO_TERRAIN)
    s = lone_snake(w, 55)
    hx, hy = s.trail[0]
    w.spawn_food(hx + math.cos(s.angle) * 10, hy + math.sin(s.angle) * 10, 10)
    w.step()
    assert s.mass >= 65
    assert s.stage == 2
    assert any(e["type"] == "evolve" for e in w.events)


def test_wall_kills_and_leaves_food():
    w = World(5, food_target=0, terrain=NO_TERRAIN)
    s = lone_snake(w, 100)
    s.trail[0] = [S["radiusMax"] + 3200, 0]
    w.step()
    assert not s.alive
    deaths = [e for e in w.events if e["type"] == "death"]
    assert deaths and deaths[0]["cause"] == "wall"


def test_body_collision_credits_the_killer():
    w = World(6, food_target=0, terrain=NO_TERRAIN)
    big = lone_snake(w, 300)
    small = lone_snake(w, 12)
    # place the small head right on the big body, away from its head
    mid = big.trail[len(big.trail) // 2]
    small.trail[0] = [mid[0], mid[1]]
    small.angle = small.target_angle = 0
    w.step()
    assert not small.alive
    assert big.alive and big.kills == 1
    total_food = sum(f.value for f in w.food.values())
    assert total_food >= 12 * 0.75 * 0.6


def test_spawn_shield_protects():
    w = World(7, food_target=0, terrain=NO_TERRAIN)
    big = lone_snake(w, 300)
    small = w.spawn_snake("s", 1, False)
    mid = big.trail[len(big.trail) // 2]
    small.trail[0] = [mid[0], mid[1]]
    w.step()
    assert small.alive


def test_bots_survive_and_grow():
    w = World(8)
    brains = {}
    for i in range(12):
        s = w.spawn_snake(f"b{i}", i % 10, True)
        s.shield_ticks = 0
        brains[s.id] = make_brain(w.rng)
    for _ in range(600):
        for s in w.snakes:
            if s.alive:
                bot_think(w, s, brains[s.id])
        w.step()
    alive = [s for s in w.snakes if s.alive]
    assert len(alive) >= 4
    assert max(s.mass for s in alive) > 40


def test_deterministic():
    def run(seed):
        w = World(seed)
        brains = {}
        for i in range(6):
            s = w.spawn_snake(f"b{i}", i, True)
            s.shield_ticks = 0
            brains[s.id] = make_brain(w.rng)
        for _ in range(200):
            for s in w.snakes:
                if s.alive:
                    bot_think(w, s, brains[s.id])
            w.step()
        return [(s.id, round(s.mass, 6), round(s.trail[0][0], 6)) for s in w.snakes]

    assert run(99) == run(99)
