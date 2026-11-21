"""Persistence: guest profiles, accounts and match results (SQLite locally, PostgreSQL in production)."""

from __future__ import annotations

import asyncio
import contextlib
import datetime as dt
import logging
from collections.abc import AsyncIterator
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Integer, String, event, func, inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from .cosmetics import owned_skins
from .goals import (
    ACHIEVEMENT_BY_KEY,
    ACHIEVEMENTS,
    daily_missions,
    day_start,
    day_stats,
    earned,
    life_stats,
    mission_state,
    seconds_to_reset,
    utc_day,
)
from .progress import level_info

log = logging.getLogger("neurosnake.db")


class Base(DeclarativeBase):
    pass


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


class Guest(Base):
    __tablename__ = "guests"
    id: Mapped[str] = mapped_column(String(16), primary_key=True)
    name: Mapped[str] = mapped_column(String(16), default="Serpent")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    games: Mapped[int] = mapped_column(Integer, default=0)
    total_kills: Mapped[int] = mapped_column(Integer, default=0)
    best_mass: Mapped[int] = mapped_column(Integer, default=0)
    xp: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class Account(Base):
    """Credentials attached to a guest identity, so progress follows the player across devices."""

    __tablename__ = "accounts"
    guest_id: Mapped[str] = mapped_column(String(16), ForeignKey("guests.id"), primary_key=True)
    #: lower-cased, unique: "Viper" and "viper" are the same account
    username_key: Mapped[str] = mapped_column(String(16), unique=True, index=True)
    username: Mapped[str] = mapped_column(String(16))
    pw_hash: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)
    #: tokens issued before this unix time are revoked (password change)
    sessions_after: Mapped[int] = mapped_column(Integer, default=0)


class Match(Base):
    __tablename__ = "matches"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    guest_id: Mapped[str] = mapped_column(String(16), ForeignKey("guests.id"), index=True)
    name: Mapped[str] = mapped_column(String(16))
    mode: Mapped[str] = mapped_column(String(8))
    max_mass: Mapped[int] = mapped_column(Integer, index=True)
    final_mass: Mapped[int] = mapped_column(Integer)
    kills: Mapped[int] = mapped_column(Integer)
    seconds: Mapped[int] = mapped_column(Integer)
    best_rank: Mapped[int] = mapped_column(Integer)
    xp: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now, index=True)


class Unlock(Base):
    """A permanent achievement."""

    __tablename__ = "achievements"
    guest_id: Mapped[str] = mapped_column(String(16), ForeignKey("guests.id"), primary_key=True)
    key: Mapped[str] = mapped_column(String(24), primary_key=True)
    unlocked_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


class MissionClaim(Base):
    """A daily mission whose XP was paid (once)."""

    __tablename__ = "mission_claims"
    guest_id: Mapped[str] = mapped_column(String(16), ForeignKey("guests.id"), primary_key=True)
    day: Mapped[str] = mapped_column(String(10), primary_key=True)
    key: Mapped[str] = mapped_column(String(24), primary_key=True)
    reward: Mapped[int] = mapped_column(Integer, default=0)


class Friend(Base):
    """One side's view of a friendship: ``out`` = I asked, ``in`` = they asked, ``ok`` = friends.
    Every relationship is stored twice (once per side), so each player's list is one indexed query."""

    __tablename__ = "friends"
    guest_id: Mapped[str] = mapped_column(String(16), ForeignKey("guests.id"), primary_key=True)
    friend_id: Mapped[str] = mapped_column(String(16), ForeignKey("guests.id"), primary_key=True)
    status: Mapped[str] = mapped_column(String(4))
    created_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True), default=_now)


MAX_FRIENDS = 100
MAX_PENDING_OUT = 20


#: columns added after a table first shipped: ``create_all`` only creates missing tables, so an existing
#: database gets these with ALTER TABLE (additive only, with a default, safe to run on every start)
ADDED_COLUMNS: list[tuple[str, str, str]] = [
    ("guests", "xp", "INTEGER NOT NULL DEFAULT 0"),
    ("matches", "xp", "INTEGER NOT NULL DEFAULT 0"),
]


def _add_missing_columns(conn) -> None:  # type: ignore[no-untyped-def]
    insp = inspect(conn)
    for table, column, ddl in ADDED_COLUMNS:
        if column not in {c["name"] for c in insp.get_columns(table)}:
            log.info("adding column %s.%s", table, column)
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))


class Database:
    def __init__(self, url: str) -> None:
        self.sqlite = url.startswith("sqlite")
        self.engine: AsyncEngine = create_async_engine(url, pool_pre_ping=True)
        self.session = async_sessionmaker(self.engine, expire_on_commit=False)
        # SQLite (local and tests) allows one writer, and a transaction that reads before writing fails at once
        # with "database is locked" if another writer got there first. Serialise writes in this process and let
        # readers run beside the writer (WAL). PostgreSQL needs neither.
        self._write_lock: asyncio.Lock | contextlib.nullcontext[None] = asyncio.Lock() if self.sqlite else contextlib.nullcontext()
        if self.sqlite:

            @event.listens_for(self.engine.sync_engine, "connect")
            def _pragmas(dbapi_conn, _record) -> None:  # type: ignore[no-untyped-def]
                # WAL itself is a property of the file, set once in init(): switching it here would take an exclusive
                # lock on every new pooled connection and stall it while any other transaction is open
                cur = dbapi_conn.cursor()
                cur.execute("PRAGMA busy_timeout=5000")
                cur.close()

    @contextlib.asynccontextmanager
    async def writing(self) -> AsyncIterator[AsyncSession]:
        """A session for a read-then-write transaction."""
        async with self._write_lock, self.session() as s:
            yield s

    async def init(self) -> None:
        if self.sqlite:
            async with self.engine.connect() as conn:
                await conn.exec_driver_sql("PRAGMA journal_mode=WAL")
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.run_sync(_add_missing_columns)

    async def close(self) -> None:
        await self.engine.dispose()

    async def ensure_guest(self, guest_id: str, name: str = "Serpent") -> None:
        async with self.writing() as s:
            if await s.get(Guest, guest_id) is None:
                s.add(Guest(id=guest_id, name=name))
                await s.commit()

    # ---------- accounts ----------
    async def create_account(self, guest_id: str, username: str, pw_hash: str) -> str | None:
        """Attaches credentials to the guest. Returns an error code ('taken', 'exists') or None on success."""
        async with self.writing() as s:
            if await s.get(Account, guest_id) is not None:
                return "exists"
            if await s.get(Guest, guest_id) is None:
                s.add(Guest(id=guest_id, name=username))
            s.add(Account(guest_id=guest_id, username_key=username.lower(), username=username, pw_hash=pw_hash))
            try:
                await s.commit()
            except IntegrityError:
                return "taken"
            return None

    async def find_account(self, username: str) -> Account | None:
        async with self.session() as s:
            return (await s.execute(select(Account).where(Account.username_key == username.lower()))).scalar_one_or_none()

    async def get_account(self, guest_id: str) -> Account | None:
        async with self.session() as s:
            return await s.get(Account, guest_id)

    async def set_password(self, guest_id: str, pw_hash: str, sessions_after: int) -> None:
        async with self.writing() as s:
            a = await s.get(Account, guest_id)
            if a is not None:
                a.pw_hash = pw_hash
                a.sessions_after = sessions_after
                await s.commit()

    async def _today(self, s, guest_id: str, day: str) -> dict[str, int]:  # type: ignore[no-untyped-def]
        rows = (
            await s.execute(
                select(Match.kills, Match.max_mass, Match.seconds, Match.best_rank).where(
                    Match.guest_id == guest_id, Match.created_at >= day_start(day)
                )
            )
        ).all()
        return day_stats([{"kills": k, "max_mass": m, "seconds": sec, "best_rank": rk} for k, m, sec, rk in rows])

    async def record_match(self, guest_id: str, name: str, mode: str, r: dict[str, Any]) -> dict[str, Any]:
        """Stores one finished life (``r[\"xp\"]`` is what the server awarded for it), then pays any daily
        mission it completed and unlocks achievements. Returns what was newly earned."""
        day = utc_day()
        async with self.writing() as s:
            g = await s.get(Guest, guest_id)
            if g is None:
                g = Guest(id=guest_id, name=name)
                s.add(g)
            g.name = name
            g.games = (g.games or 0) + 1
            g.total_kills = (g.total_kills or 0) + int(r["kills"])
            g.best_mass = max(g.best_mass or 0, int(r["max_mass"]))
            g.xp = (g.xp or 0) + int(r.get("xp", 0))
            s.add(
                Match(
                    guest_id=guest_id,
                    name=name,
                    mode=mode,
                    max_mass=int(r["max_mass"]),
                    final_mass=int(r["final_mass"]),
                    kills=int(r["kills"]),
                    seconds=int(r["seconds"]),
                    best_rank=int(r["best_rank"]),
                    xp=int(r.get("xp", 0)),
                )
            )
            await s.flush()
            level_before = level_info((g.xp or 0) - int(r.get("xp", 0)))["level"]

            # daily missions: pay each newly completed one once
            claimed = set(
                (await s.execute(select(MissionClaim.key).where(MissionClaim.guest_id == guest_id, MissionClaim.day == day))).scalars()
            )
            stats = await self._today(s, guest_id, day)
            missions = []
            for m in daily_missions(guest_id, day):
                st = mission_state(m, stats)
                if st["done"] and m["key"] not in claimed:
                    s.add(MissionClaim(guest_id=guest_id, day=day, key=m["key"], reward=m["reward"]))
                    g.xp += m["reward"]
                    missions.append({"title": m["title"], "reward": m["reward"]})

            # achievements
            have = set((await s.execute(select(Unlock.key).where(Unlock.guest_id == guest_id))).scalars())
            skins_before = set(owned_skins(level_before, have))
            totals = {"games": g.games, "kills": g.total_kills, "level": level_info(g.xp)["level"]}
            new = sorted(earned(life_stats(r), totals) - have, key=[a.key for a in ACHIEVEMENTS].index)
            for key in new:
                s.add(Unlock(guest_id=guest_id, key=key))
            await s.commit()
            level = level_info(g.xp)["level"]
            skins = sorted(set(owned_skins(level, have | set(new))) - skins_before)
            return {
                "skins": skins,
                "missions": missions,
                "achievements": [{"key": k, "name": ACHIEVEMENT_BY_KEY[k].name} for k in new],
                "level": level,
                "levelUp": level > level_before,
            }

    # ---------- friends ----------
    @staticmethod
    async def _friends_full(s: AsyncSession, a: str, b: str) -> bool:
        """Neither side may accept more friends than the configured cap."""
        rows = (
            await s.execute(
                select(Friend.guest_id, func.count())
                .where(Friend.guest_id.in_((a, b)), Friend.status == "ok")
                .group_by(Friend.guest_id)
            )
        ).all()
        return any(count >= MAX_FRIENDS for _gid, count in rows)

    async def friend_request(self, me: str, username: str) -> str:
        """Asks ``username`` to be friends. Returns 'sent', 'accepted' (they had asked first), or an error code:
        'not_found', 'self', 'already', 'pending', 'limit'."""
        async with self.writing() as s:
            other = (await s.execute(select(Account).where(Account.username_key == username.lower()))).scalar_one_or_none()
            if other is None:
                return "not_found"
            if other.guest_id == me:
                return "self"
            mine = await s.get(Friend, (me, other.guest_id))
            if mine is not None:
                if mine.status == "in":  # they asked first: this is a yes
                    if await self._friends_full(s, me, other.guest_id):
                        return "limit"
                    mine.status = "ok"
                    theirs = await s.get(Friend, (other.guest_id, me))
                    if theirs is not None:
                        theirs.status = "ok"
                    await s.commit()
                    return "accepted"
                return "already" if mine.status == "ok" else "pending"
            counts = dict((await s.execute(select(Friend.status, func.count()).where(Friend.guest_id == me).group_by(Friend.status))).all())
            if counts.get("ok", 0) >= MAX_FRIENDS or counts.get("out", 0) >= MAX_PENDING_OUT:
                return "limit"
            theirs_ok = (
                await s.execute(select(func.count()).where(Friend.guest_id == other.guest_id, Friend.status == "ok"))
            ).scalar() or 0
            if theirs_ok >= MAX_FRIENDS:
                return "limit"
            s.add(Friend(guest_id=me, friend_id=other.guest_id, status="out"))
            s.add(Friend(guest_id=other.guest_id, friend_id=me, status="in"))
            await s.commit()
            return "sent"

    async def friend_accept(self, me: str, username: str) -> bool | str:
        async with self.writing() as s:
            other = (await s.execute(select(Account).where(Account.username_key == username.lower()))).scalar_one_or_none()
            if other is None:
                return False
            mine = await s.get(Friend, (me, other.guest_id))
            theirs = await s.get(Friend, (other.guest_id, me))
            if mine is None or theirs is None or mine.status != "in":
                return False
            if await self._friends_full(s, me, other.guest_id):
                return "limit"
            mine.status = theirs.status = "ok"
            await s.commit()
            return True

    async def friend_remove(self, me: str, username: str) -> bool:
        """Unfriends, declines an incoming request or cancels an outgoing one."""
        async with self.writing() as s:
            other = (await s.execute(select(Account).where(Account.username_key == username.lower()))).scalar_one_or_none()
            if other is None:
                return False
            rows = [await s.get(Friend, (me, other.guest_id)), await s.get(Friend, (other.guest_id, me))]
            if rows[0] is None:
                return False
            for r in rows:
                if r is not None:
                    await s.delete(r)
            await s.commit()
            return True

    async def friends(self, me: str) -> list[dict[str, Any]]:
        """My friendships and requests, with each player's username and level."""
        async with self.session() as s:
            rows = (
                await s.execute(
                    select(Friend.friend_id, Friend.status, Account.username, Guest.xp)
                    .join(Account, Account.guest_id == Friend.friend_id)
                    .join(Guest, Guest.id == Friend.friend_id)
                    .where(Friend.guest_id == me)
                    .order_by(Account.username_key)
                )
            ).all()
            return [{"id": fid, "status": st, "username": un, "level": level_info(xp or 0)["level"]} for fid, st, un, xp in rows]

    async def owned_skins(self, guest_id: str) -> list[int]:
        async with self.session() as s:
            g = await s.get(Guest, guest_id)
            if g is None:
                return owned_skins(1, ())
            keys = (await s.execute(select(Unlock.key).where(Unlock.guest_id == guest_id))).scalars()
            return owned_skins(level_info(g.xp or 0)["level"], keys)

    async def profile(self, guest_id: str) -> dict[str, Any] | None:
        async with self.session() as s:
            g = await s.get(Guest, guest_id)
            if g is None:
                return None
            rows = (
                await s.execute(
                    select(Match).where(Match.guest_id == guest_id).order_by(Match.created_at.desc(), Match.id.desc()).limit(10)
                )
            ).scalars()
            day = utc_day()
            stats = await self._today(s, guest_id, day)
            unlocked = {u.key: u.unlocked_at for u in (await s.execute(select(Unlock).where(Unlock.guest_id == guest_id))).scalars()}
            return {
                "missions": [mission_state(m, stats) for m in daily_missions(guest_id, day)],
                "missionsReset": seconds_to_reset(),
                "skins": owned_skins(level_info(g.xp or 0)["level"], unlocked),
                "achievements": [
                    {
                        "key": a.key,
                        "name": a.name,
                        "desc": a.desc,
                        "at": unlocked[a.key].isoformat() if a.key in unlocked and unlocked[a.key] else None,
                        "unlocked": a.key in unlocked,
                    }
                    for a in ACHIEVEMENTS
                ],
                "name": g.name,
                "games": g.games,
                "totalKills": g.total_kills,
                "bestMass": g.best_mass,
                "xp": g.xp or 0,
                **level_info(g.xp or 0),
                "recent": [
                    {
                        "mode": m.mode,
                        "maxMass": m.max_mass,
                        "kills": m.kills,
                        "seconds": m.seconds,
                        "bestRank": m.best_rank,
                        "xp": m.xp or 0,
                        "at": m.created_at.isoformat() if m.created_at else None,
                    }
                    for m in rows
                ],
            }

    @staticmethod
    def _window(q, since: dt.datetime | None, until: dt.datetime | None):  # type: ignore[no-untyped-def]
        q = q.where(Match.mode == "quick")
        if since is not None:
            q = q.where(Match.created_at >= since)
        if until is not None:
            q = q.where(Match.created_at < until)
        return q

    def _best_quick_runs(self, since: dt.datetime | None, until: dt.datetime | None):
        """The best mass run for each player, with its OWN kills and achieved-at timestamp.

        A stable match ID breaks ties when multiple matches have the same timestamp.
        """
        ranked = self._window(
            select(
                Match.guest_id,
                Match.max_mass.label("mass"),
                Match.kills,
                Match.created_at.label("achieved_at"),
                Match.id.label("match_id"),
                func.row_number()
                .over(
                    partition_by=Match.guest_id,
                    order_by=(Match.max_mass.desc(), Match.created_at.asc(), Match.id.asc()),
                )
                .label("rn"),
            ),
            since,
            until,
        ).subquery()
        return (
            select(ranked.c.guest_id, ranked.c.mass, ranked.c.kills, ranked.c.achieved_at, ranked.c.match_id)
            .where(ranked.c.rn == 1)
            .subquery()
        )

    async def leaderboard(
        self, since: dt.datetime | None = None, until: dt.datetime | None = None, limit: int = 20
    ) -> list[dict[str, Any]]:
        """Best Quick Play match per player in [since, until), with kills from that same match."""
        best = self._best_quick_runs(since, until)
        async with self.session() as s:
            rows = (
                await s.execute(
                    select(best.c.guest_id, best.c.mass, best.c.kills)
                    .order_by(best.c.mass.desc(), best.c.achieved_at.asc(), best.c.match_id.asc())
                    .limit(limit)
                )
            ).all()
            names = {}
            if rows:
                gs = (await s.execute(select(Guest.id, Guest.name).where(Guest.id.in_([r[0] for r in rows])))).all()
                names = {g[0]: g[1] for g in gs}
            return [{"name": names.get(r[0], "Serpent"), "mass": int(r[1]), "kills": int(r[2])} for r in rows]

    async def rank_of(self, guest_id: str, since: dt.datetime | None = None, until: dt.datetime | None = None) -> dict[str, int] | None:
        """Position of the player's best qualifying run, using the leaderboard's exact tie-breakers."""
        best = self._best_quick_runs(since, until)
        async with self.session() as s:
            me = (await s.execute(select(best.c.mass, best.c.achieved_at, best.c.match_id).where(best.c.guest_id == guest_id))).first()
            if me is None:
                return None
            mass, achieved_at, match_id = me
            ahead_q = (
                select(func.count())
                .select_from(best)
                .where(
                    (best.c.mass > mass)
                    | (
                        (best.c.mass == mass)
                        & ((best.c.achieved_at < achieved_at) | ((best.c.achieved_at == achieved_at) & (best.c.match_id < match_id)))
                    )
                )
            )
            ahead = (await s.execute(ahead_q)).scalar() or 0
            return {"rank": int(ahead) + 1, "mass": int(mass)}
