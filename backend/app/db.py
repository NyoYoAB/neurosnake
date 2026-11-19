"""Persistence: guest profiles, accounts and match results (SQLite locally, PostgreSQL in production)."""

from __future__ import annotations

import datetime as dt
import logging
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Integer, String, func, inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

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
        self.engine: AsyncEngine = create_async_engine(url, pool_pre_ping=True)
        self.session = async_sessionmaker(self.engine, expire_on_commit=False)

    async def init(self) -> None:
        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.run_sync(_add_missing_columns)

    async def close(self) -> None:
        await self.engine.dispose()

    async def ensure_guest(self, guest_id: str, name: str = "Serpent") -> None:
        async with self.session() as s:
            if await s.get(Guest, guest_id) is None:
                s.add(Guest(id=guest_id, name=name))
                await s.commit()

    # ---------- accounts ----------
    async def create_account(self, guest_id: str, username: str, pw_hash: str) -> str | None:
        """Attaches credentials to the guest. Returns an error code ('taken', 'exists') or None on success."""
        async with self.session() as s:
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
        async with self.session() as s:
            a = await s.get(Account, guest_id)
            if a is not None:
                a.pw_hash = pw_hash
                a.sessions_after = sessions_after
                await s.commit()

    async def record_match(self, guest_id: str, name: str, mode: str, r: dict[str, Any]) -> None:
        """Stores one finished life; ``r[\"xp\"]`` is what the server awarded for it."""
        async with self.session() as s:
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
            await s.commit()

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
            return {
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

    async def leaderboard(self, days: int | None, limit: int = 20) -> list[dict[str, Any]]:
        """Best run per guest, optionally within the last ``days`` days."""
        async with self.session() as s:
            best = func.max(Match.max_mass).label("best")
            q = select(Match.guest_id, best, func.max(Match.kills).label("kills")).where(Match.mode == "quick")
            if days is not None:
                q = q.where(Match.created_at >= _now() - dt.timedelta(days=days))
            q = q.group_by(Match.guest_id).order_by(best.desc()).limit(limit)
            rows = (await s.execute(q)).all()
            names = {}
            if rows:
                gs = (await s.execute(select(Guest.id, Guest.name).where(Guest.id.in_([r[0] for r in rows])))).all()
                names = {g[0]: g[1] for g in gs}
            return [{"name": names.get(r[0], "Serpent"), "mass": int(r[1]), "kills": int(r[2])} for r in rows]
