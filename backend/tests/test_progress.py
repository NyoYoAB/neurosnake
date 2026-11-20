import asyncio
import json
import sqlite3
import time

from app.db import Database
from app.progress import LEVEL_CAP, level_info, match_xp, xp_to_reach
from app.sim.world import R
from tests.helpers import guest
from tests.test_server import recv_until


def r(seconds=0, max_mass=0, kills=0, best_rank=999):
    return {"seconds": seconds, "max_mass": max_mass, "kills": kills, "best_rank": best_rank}


def test_match_xp_rewards_each_stat_with_caps():
    assert match_xp(r()) == 0
    assert match_xp(r(seconds=60)) == 10
    assert match_xp(r(max_mass=400)) == 10
    assert match_xp(r(kills=2)) == 30
    # caps: ten minutes, 20k mass, 30 kills
    assert match_xp(r(seconds=99999, max_mass=10**9, kills=999)) == 100 + 500 + 450
    # placement counts only after a real life, so dying right after spawning in a small arena earns nothing
    assert match_xp(r(seconds=5, best_rank=1)) == 0
    assert match_xp(r(seconds=30, best_rank=1)) == 5 + 50
    assert match_xp(r(seconds=30, best_rank=3)) == 5 + 25
    assert match_xp(r(seconds=30, best_rank=10)) == 5 + 10
    assert match_xp(r(seconds=30, best_rank=11)) == 5


def test_level_curve():
    assert [xp_to_reach(n) for n in (1, 2, 3, 4, 10)] == [0, 100, 300, 600, 4500]
    assert level_info(0) == {"level": 1, "levelXp": 0, "levelNeed": 100}
    assert level_info(99) == {"level": 1, "levelXp": 99, "levelNeed": 100}
    assert level_info(100) == {"level": 2, "levelXp": 0, "levelNeed": 200}
    assert level_info(4499)["level"] == 9 and level_info(4500)["level"] == 10
    for xp in range(0, 30000, 37):  # the closed form agrees with the definition everywhere
        info = level_info(xp)
        assert xp_to_reach(info["level"]) <= xp < xp_to_reach(info["level"] + 1)
    assert level_info(xp_to_reach(LEVEL_CAP) + 10**6) == {"level": LEVEL_CAP, "levelXp": 0, "levelNeed": 0}


def test_existing_database_gains_the_xp_columns(tmp_path):
    path = tmp_path / "old.db"
    con = sqlite3.connect(path)  # the schema as it shipped before progression
    con.executescript(
        """
        CREATE TABLE guests (id VARCHAR(16) PRIMARY KEY, name VARCHAR(16), created_at DATETIME,
            games INTEGER, total_kills INTEGER, best_mass INTEGER);
        CREATE TABLE matches (id INTEGER PRIMARY KEY AUTOINCREMENT, guest_id VARCHAR(16), name VARCHAR(16),
            mode VARCHAR(8), max_mass INTEGER, final_mass INTEGER, kills INTEGER, seconds INTEGER,
            best_rank INTEGER, created_at DATETIME);
        INSERT INTO guests VALUES ('g1', 'Old', NULL, 3, 4, 500);
        """
    )
    con.commit()
    con.close()

    async def go():
        db = Database(f"sqlite+aiosqlite:///{path}")
        await db.init()
        await db.init()  # idempotent
        before = await db.profile("g1")
        await db.record_match("g1", "Old", "quick", {**r(seconds=60, max_mass=400, kills=1, best_rank=4), "final_mass": 10, "xp": 140})
        after = await db.profile("g1")
        await db.close()
        return before, after

    before, after = asyncio.run(go())
    assert before["games"] == 3 and before["xp"] == 0 and before["level"] == 1
    # the life's 140 XP, plus any daily mission it completed (missions depend on the player and the date)
    bonus = sum(m["reward"] for m in after["missions"] if m["done"])
    assert after["games"] == 4 and after["xp"] == 140 + bonus
    assert after["level"] == level_info(140 + bonus)["level"]
    assert after["recent"][0]["xp"] == 140


def test_server_awards_xp_on_death_and_reports_it(client):
    tok = guest(client, "Grinder")
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Grinder", "cls": 0, "mode": "quick"}))
        me = json.loads(ws.receive_text())["you"]
        recv_until(ws, lambda m: m.get("t") == "s")
        room = next(iter(client.app.state.ns.rooms.rooms.values()))
        snake = next(s for s in room.world.snakes if s.id == me)
        # a measured life: a minute alive, peak 800 mass, 2 kills, ranked 2nd
        snake.stats.born_tick = room.world.tick - 60 * 20
        snake.stats.max_mass = 800
        snake.stats.best_rank = 2
        snake.kills = 2
        # then it crashes into the arena wall (inside the room's own tick, as in real play)
        snake.shield_ticks = 0
        snake.trail = [[R + 50 - i * 4, 0.0] for i in range(len(snake.trail))]
        dead = recv_until(ws, lambda m: m.get("t") == "s" and "dead" in m)["dead"]
        expected = match_xp(r(seconds=60, max_mass=800, kills=2, best_rank=2))
        assert dead["xp"] == expected == 10 + 20 + 30 + 25
        ws.send_text(json.dumps({"t": "leave"}))
    time.sleep(0.2)
    prof = client.get("/api/me", headers={"Authorization": f"Bearer {tok}"}).json()
    # the life's XP, plus any daily mission it happened to complete (missions vary per player and day)
    bonus = sum(m["reward"] for m in prof["missions"] if m["done"])
    assert prof["xp"] == expected + bonus
    assert prof["recent"][0]["xp"] == expected
