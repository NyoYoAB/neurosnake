import asyncio
import datetime as dt
import secrets

from sqlalchemy import select, update

from app.db import Database, Match
from app.seasons import season, season_number
from app.security import verify_token
from tests.helpers import SECRET, guest

UTC = dt.UTC


def test_season_numbers_follow_calendar_months():
    assert season_number(dt.datetime(2026, 10, 31, tzinfo=UTC)) == 1  # before launch counts as the first
    assert season_number(dt.datetime(2026, 11, 1, tzinfo=UTC)) == 1
    assert season_number(dt.datetime(2026, 11, 30, 23, 59, tzinfo=UTC)) == 1
    assert season_number(dt.datetime(2026, 12, 1, tzinfo=UTC)) == 2
    assert season_number(dt.datetime(2027, 1, 15, tzinfo=UTC)) == 3
    s = season(3, dt.datetime(2027, 1, 15, tzinfo=UTC))
    assert s["name"] == "Season 3"
    assert s["start"] == dt.datetime(2027, 1, 1, tzinfo=UTC) and s["end"] == dt.datetime(2027, 2, 1, tzinfo=UTC)
    assert s["endsIn"] == 17 * 86400
    assert season(14, dt.datetime(2027, 12, 2, tzinfo=UTC))["start"] == dt.datetime(2027, 12, 1, tzinfo=UTC)


def _life(mass):
    return {"seconds": 40, "max_mass": mass, "kills": 1, "best_rank": 5, "final_mass": 10, "xp": 0}


def test_leaderboard_periods_and_your_place(client):
    db = client.app.state.ns.db
    now = dt.datetime.now(UTC)
    this_season = season(season_number(now), now)
    last_start = season(season_number(now) - 1, now)["start"] if season_number(now) > 1 else None

    # unique names: CI also runs against a shared PostgreSQL database that other tests write to
    tag = secrets.token_hex(3)
    names = {k: f"{k}{tag}" for k in ("Ana", "Bo", "Cy")}
    toks = {k: guest(client, n) for k, n in names.items()}
    ids = {k: verify_token(SECRET, t) for k, t in toks.items()}

    async def setup():
        await db.record_match(ids["Ana"], names["Ana"], "quick", _life(900))
        await db.record_match(ids["Bo"], names["Bo"], "quick", _life(500))
        await db.record_match(ids["Bo"], names["Bo"], "private", _life(99999))  # private arenas never count
        await db.record_match(ids["Cy"], names["Cy"], "quick", _life(5000))
        # Cy's big run happened before this season
        async with db.writing() as s:
            await s.execute(update(Match).where(Match.guest_id == ids["Cy"]).values(created_at=this_season["start"] - dt.timedelta(days=3)))
            await s.commit()

    client.portal.call(setup)

    mine = set(names.values())

    def board(period, who=None):
        h = {"Authorization": f"Bearer {toks[who]}"} if who else {}
        r = client.get(f"/api/leaderboard?period={period}", headers=h)
        assert r.status_code == 200
        out = r.json()
        out["names"] = [e["name"] for e in out["entries"] if e["name"] in mine]
        return out

    season_board = board("season", "Bo")
    assert season_board["names"] == [names["Ana"], names["Bo"]]
    assert season_board["season"]["name"] == this_season["name"] and season_board["season"]["endsIn"] > 0
    you = season_board["you"]
    assert you["mass"] == 500 and you["rank"] == 1 + sum(e["mass"] > 500 for e in season_board["entries"])
    assert board("season", "Cy")["you"] is None  # nothing this season
    assert board("season")["you"] is None  # anonymous

    everything = board("all", "Cy")
    assert everything["names"][:3] == [names["Cy"], names["Ana"], names["Bo"]]
    assert everything["you"]["mass"] == 5000

    last = board("last")
    if last_start is not None and this_season["start"] - dt.timedelta(days=3) >= last_start:
        assert last["names"] == [names["Cy"]]
    assert client.get("/api/leaderboard?period=decade").status_code == 422


def test_your_rank_matches_your_row_when_scores_tie(tmp_path):
    async def go():
        db = Database(f"sqlite+aiosqlite:///{tmp_path / 't.db'}")
        await db.init()
        for i, (gid, mass) in enumerate([("a", 27), ("b", 40), ("c", 27), ("d", 27), ("e", 10)]):
            await db.ensure_guest(gid, gid.upper())
            await db.record_match(gid, gid.upper(), "quick", _life(mass))
            async with db.writing() as s:  # strictly increasing times: a reached 27 before c and d
                when = dt.datetime(2026, 11, 2, tzinfo=UTC) + dt.timedelta(minutes=i)
                await s.execute(update(Match).where(Match.guest_id == gid).values(created_at=when))
                await s.commit()
        board = [e["name"] for e in await db.leaderboard()]
        ranks = {g: (await db.rank_of(g))["rank"] for g in "abcde"}
        await db.close()
        return board, ranks

    board, ranks = asyncio.run(go())
    assert board == ["B", "A", "C", "D", "E"]
    assert [ranks[n.lower()] for n in board] == [1, 2, 3, 4, 5]


def test_best_match_kills_and_tie_rank_use_same_run(tmp_path):
    async def go():
        db = Database(f"sqlite+aiosqlite:///{tmp_path / 'best.db'}")
        await db.init()
        when = dt.datetime(2026, 11, 2, tzinfo=UTC)

        async def add(gid, mass, kills, minute):
            await db.ensure_guest(gid, gid.upper())
            await db.record_match(gid, gid.upper(), "quick", {**_life(mass), "kills": kills})
            async with db.writing() as s:
                match_id = (await s.execute(select(Match.id).order_by(Match.id.desc()).limit(1))).scalar_one()
                await s.execute(update(Match).where(Match.id == match_id).values(created_at=when + dt.timedelta(minutes=minute)))
                await s.commit()

        # Player A played first, but their best score was achieved AFTER player B's tied best.
        # The old query used A's first-ever play for tie-breaking, and displayed 50 kills from a lesser run.
        await add("a", 100, 50, 0)
        await add("b", 500, 3, 1)
        await add("a", 500, 2, 2)
        await add("c", 300, 7, 3)

        board = await db.leaderboard()
        ranks = {gid: await db.rank_of(gid) for gid in ("a", "b", "c")}
        await db.close()
        return board, ranks

    board, ranks = asyncio.run(go())
    assert board == [
        {"name": "B", "mass": 500, "kills": 3},
        {"name": "A", "mass": 500, "kills": 2},
        {"name": "C", "mass": 300, "kills": 7},
    ]
    assert ranks == {
        "a": {"rank": 2, "mass": 500},
        "b": {"rank": 1, "mass": 500},
        "c": {"rank": 3, "mass": 300},
    }
