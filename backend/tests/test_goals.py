import asyncio
import json

from app.db import Database
from app.goals import ACHIEVEMENTS, daily_missions, day_stats, earned, life_stats, mission_state
from app.sim.world import R
from tests.helpers import guest
from tests.test_server import recv_until


def life(seconds=60, max_mass=100, kills=0, best_rank=50, final_mass=10):
    return {"seconds": seconds, "max_mass": max_mass, "kills": kills, "best_rank": best_rank, "final_mass": final_mass}


def test_daily_missions_are_stable_varied_and_distinct():
    a = daily_missions("guest-a", "2026-11-19")
    assert a == daily_missions("guest-a", "2026-11-19")  # stable for the day
    assert len(a) == 3 and len({m["stat"] for m in a}) == 3
    sets = {tuple(m["key"] for m in daily_missions(f"g{i}", "2026-11-19")) for i in range(40)}
    assert len(sets) > 10  # players get different sets
    days = {tuple(m["key"] for m in daily_missions("guest-a", f"2026-11-{d:02d}")) for d in range(1, 29)}
    assert len(days) > 5  # and a new set most days


def test_day_stats_and_mission_progress():
    st = day_stats([life(seconds=20, best_rank=1, kills=2), life(seconds=200, max_mass=700, best_rank=4, kills=1)])
    # the 20 s life's first place does not count: placements need 30 s alive
    assert st == {"games": 2, "kills": 3, "peak": 700, "life": 200, "top": 4, "time": 220}
    kills = {"key": "kills5", "stat": "kills", "title": "", "goal": 5, "reward": 90, "lowerIsBetter": False}
    assert mission_state(kills, st) == {"key": "kills5", "title": "", "progress": 3, "goal": 5, "reward": 90, "done": False}
    top3 = {"key": "top3", "stat": "top", "title": "", "goal": 3, "reward": 100, "lowerIsBetter": True}
    assert mission_state(top3, st)["done"] is False
    top10 = {**top3, "goal": 10}
    assert mission_state(top10, st) | {"key": "", "reward": 0} == {
        "key": "",
        "title": "",
        "progress": 1,
        "goal": 1,
        "reward": 0,
        "done": True,
    }


def test_achievement_rules():
    totals = {"games": 1, "kills": 0, "level": 1}
    assert earned(life_stats(life()), totals) == set()
    assert earned(life_stats(life(kills=10, max_mass=5000, seconds=300, best_rank=1)), totals) == {
        "first_blood",
        "massacre",
        "heavyweight",
        "leviathan",
        "survivor",
        "crowned",
    }
    assert "crowned" not in earned(life_stats(life(seconds=10, best_rank=1)), totals)
    assert earned(None, {"games": 100, "kills": 100, "level": 25}) == {"regular", "veteran", "slayer", "ascendant", "mythic"}
    assert len({a.key for a in ACHIEVEMENTS}) == len(ACHIEVEMENTS)


def test_missions_pay_once_and_achievements_unlock_once(tmp_path):
    async def go():
        db = Database(f"sqlite+aiosqlite:///{tmp_path / 'g.db'}")
        await db.init()
        await db.ensure_guest("g1", "Ace")
        big = {**life(seconds=1300, max_mass=1200, kills=9, best_rank=1), "xp": 0}
        first = await db.record_match("g1", "Ace", "quick", big)
        p1 = await db.profile("g1")
        second = await db.record_match("g1", "Ace", "quick", big)
        p2 = await db.profile("g1")
        await db.close()
        return first, p1, second, p2

    first, p1, second, p2 = asyncio.run(go())
    missions = p1["missions"]
    # one monster life completes every mission except perhaps "play N lives"
    paid = sum(m["reward"] for m in missions if m["done"])
    assert paid > 0 and sum(m["reward"] for m in first["missions"]) == paid
    assert p1["xp"] == paid  # the lives themselves were recorded with 0 XP here
    assert {a["key"] for a in first["achievements"]} >= {"first_blood", "heavyweight", "survivor", "endless", "crowned"}
    assert first["levelUp"] is True and first["level"] == p1["level"] > 1
    # the same again pays nothing twice and unlocks nothing new (except a games mission that just completed)
    assert all(m["title"].startswith("Play") for m in second["missions"])
    assert second["achievements"] == []
    unlocked = [a for a in p2["achievements"] if a["unlocked"]]
    assert len(unlocked) == len(first["achievements"]) and all(a["at"] for a in unlocked)
    assert 0 < p2["missionsReset"] <= 86400


def test_awards_reach_the_player_over_the_socket(client):
    tok = guest(client, "Firsty")
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Firsty", "cls": 0, "mode": "quick"}))
        me = json.loads(ws.receive_text())["you"]
        recv_until(ws, lambda m: m.get("t") == "s")
        room = next(iter(client.app.state.ns.rooms.rooms.values()))
        snake = next(s for s in room.world.snakes if s.id == me)
        snake.kills = 1  # a first kill, then a crash into the wall
        snake.shield_ticks = 0
        snake.trail = [[R + 50 - i * 4, 0.0] for i in range(len(snake.trail))]
        award = recv_until(ws, lambda m: m.get("t") == "award", limit=400)
        assert {"key": "first_blood", "name": "First Blood"} in award["achievements"]
        ws.send_text(json.dumps({"t": "leave"}))


def test_concurrent_results_do_not_lock_sqlite(tmp_path):
    """Many lives ending at once (plus profile reads) must all be stored: SQLite allows a single writer."""

    async def go():
        db = Database(f"sqlite+aiosqlite:///{tmp_path / 'c.db'}")
        await db.init()
        gids = [f"g{i}" for i in range(5)]
        jobs = [db.record_match(g, g, "quick", {**life(kills=1), "xp": 10}) for g in gids for _ in range(6)]
        jobs += [db.profile(g) for g in gids]
        await asyncio.gather(*jobs)
        out = [await db.profile(g) for g in gids]
        await db.close()
        return out

    for p in asyncio.run(go()):
        assert p["games"] == 6 and p["totalKills"] == 6
