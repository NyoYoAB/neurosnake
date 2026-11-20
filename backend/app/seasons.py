"""Seasons: the leaderboard resets every calendar month (UTC), numbered from the first season.

Configured in ``shared/game-config.json`` (``seasons.firstMonth``). Matches are never deleted: a season is
just a time window over the recorded lives, so past seasons stay viewable.
"""

from __future__ import annotations

import datetime as dt
from typing import Any

from .sim.config import CONFIG

_Y, _M = (int(x) for x in CONFIG["seasons"]["firstMonth"].split("-"))
LENGTH = int(CONFIG["seasons"]["lengthMonths"])


def _month_start(index: int) -> dt.datetime:
    """Start of the month ``index`` months after the first season's."""
    m = _M - 1 + index
    return dt.datetime(_Y + m // 12, m % 12 + 1, 1, tzinfo=dt.UTC)


def season_number(now: dt.datetime | None = None) -> int:
    now = (now or dt.datetime.now(dt.UTC)).astimezone(dt.UTC)
    months = (now.year - _Y) * 12 + (now.month - _M)
    return max(0, months) // LENGTH + 1


def season(number: int, now: dt.datetime | None = None) -> dict[str, Any]:
    now = (now or dt.datetime.now(dt.UTC)).astimezone(dt.UTC)
    start = _month_start((number - 1) * LENGTH)
    end = _month_start(number * LENGTH)
    return {
        "number": number,
        "name": f"Season {number}",
        "start": start,
        "end": end,
        "endsIn": max(0, int((end - now).total_seconds())),
    }


def public(s: dict[str, Any]) -> dict[str, Any]:
    return {**s, "start": s["start"].isoformat(), "end": s["end"].isoformat()}
