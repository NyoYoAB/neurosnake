"""Daily missions and achievements, judged by the server from the matches it recorded itself.

Missions: three a day per player (UTC days), picked deterministically from the player id and the date, so
everyone gets a different but stable set. Progress is read from that day's recorded matches; completing one
pays its XP once (the claim is stored). Achievements are permanent unlocks from one life or from lifetime
totals. Nothing here trusts the client.
"""

from __future__ import annotations

import datetime as dt
import hashlib
from dataclasses import dataclass
from typing import Any

#: rank bonus rules apply to missions too: a placement only counts after this long alive
RANK_MIN_SECONDS = 30
NO_RANK = 999


@dataclass(frozen=True)
class MissionKind:
    stat: str  # key into the day's stats
    title: str  # {n} goal as is, {m} goal in minutes
    tiers: tuple[tuple[int, int], ...]  # (goal, reward XP)
    lower_is_better: bool = False


MISSION_KINDS: tuple[MissionKind, ...] = (
    MissionKind("kills", "Devour {n} serpents", ((3, 60), (5, 90), (8, 140))),
    MissionKind("games", "Play {n} online lives", ((3, 40), (5, 70))),
    MissionKind("peak", "Reach {n} mass in one life", ((300, 50), (600, 90), (1000, 140))),
    MissionKind("life", "Survive {m} minutes in one life", ((120, 60), (240, 110))),
    MissionKind("top", "Finish in the top {n}", ((10, 50), (3, 100)), lower_is_better=True),
    MissionKind("time", "Spend {m} minutes in the arena", ((600, 60), (1200, 110))),
)
MISSIONS_PER_DAY = 3


def utc_day(now: dt.datetime | None = None) -> str:
    return (now or dt.datetime.now(dt.UTC)).astimezone(dt.UTC).date().isoformat()


def day_start(day: str) -> dt.datetime:
    return dt.datetime.fromisoformat(day).replace(tzinfo=dt.UTC)


def seconds_to_reset(now: dt.datetime | None = None) -> int:
    now = (now or dt.datetime.now(dt.UTC)).astimezone(dt.UTC)
    tomorrow = day_start(now.date().isoformat()) + dt.timedelta(days=1)
    return max(0, int((tomorrow - now).total_seconds()))


def _h(*parts: str) -> bytes:
    return hashlib.sha256(":".join(parts).encode()).digest()


def daily_missions(guest_id: str, day: str) -> list[dict[str, Any]]:
    kinds = sorted(MISSION_KINDS, key=lambda k: _h(day, guest_id, k.stat))[:MISSIONS_PER_DAY]
    out = []
    for k in kinds:
        goal, reward = k.tiers[_h(day, guest_id, k.stat, "tier")[0] % len(k.tiers)]
        out.append(
            {
                "key": f"{k.stat}{goal}",
                "stat": k.stat,
                "title": k.title.format(n=f"{goal:,}", m=goal // 60),
                "goal": goal,
                "reward": reward,
                "lowerIsBetter": k.lower_is_better,
            }
        )
    return out


def day_stats(lives: list[dict[str, int]]) -> dict[str, int]:
    """Aggregates one day's recorded lives (dicts with kills, max_mass, seconds, best_rank)."""
    ranked = [lf["best_rank"] for lf in lives if lf["seconds"] >= RANK_MIN_SECONDS]
    return {
        "games": len(lives),
        "kills": sum(lf["kills"] for lf in lives),
        "peak": max((lf["max_mass"] for lf in lives), default=0),
        "life": max((lf["seconds"] for lf in lives), default=0),
        "top": min(ranked, default=NO_RANK),
        "time": sum(lf["seconds"] for lf in lives),
    }


def mission_state(m: dict[str, Any], stats: dict[str, int]) -> dict[str, Any]:
    v = stats[m["stat"]]
    if m["lowerIsBetter"]:
        done = v <= m["goal"]
        progress, goal = (1 if done else 0), 1
    else:
        done = v >= m["goal"]
        progress, goal = min(v, m["goal"]), m["goal"]
    return {"key": m["key"], "title": m["title"], "progress": progress, "goal": goal, "reward": m["reward"], "done": done}


@dataclass(frozen=True)
class Achievement:
    key: str
    name: str
    desc: str
    scope: str  # "life" (one life's result) or "total" (lifetime)
    stat: str
    threshold: int
    lower_is_better: bool = False


ACHIEVEMENTS: tuple[Achievement, ...] = (
    Achievement("first_blood", "First Blood", "Devour a serpent", "life", "kills", 1),
    Achievement("massacre", "Massacre", "Devour 10 serpents in one life", "life", "kills", 10),
    Achievement("heavyweight", "Heavyweight", "Reach 1,000 mass", "life", "peak", 1000),
    Achievement("leviathan", "Leviathan", "Reach 5,000 mass", "life", "peak", 5000),
    Achievement("world_serpent", "World Serpent", "Reach 15,000 mass", "life", "peak", 15000),
    Achievement("survivor", "Survivor", "Stay alive for 5 minutes", "life", "life", 300),
    Achievement("endless", "Endless", "Stay alive for 15 minutes", "life", "life", 900),
    Achievement("crowned", "Crowned", "Top the leaderboard", "life", "top", 1, lower_is_better=True),
    Achievement("regular", "Regular", "Play 10 online lives", "total", "games", 10),
    Achievement("veteran", "Veteran", "Play 100 online lives", "total", "games", 100),
    Achievement("slayer", "Slayer", "Devour 100 serpents in total", "total", "kills", 100),
    Achievement("ascendant", "Ascendant", "Reach level 10", "total", "level", 10),
    Achievement("mythic", "Mythic", "Reach level 25", "total", "level", 25),
)
ACHIEVEMENT_BY_KEY = {a.key: a for a in ACHIEVEMENTS}


def life_stats(r: dict[str, Any]) -> dict[str, int]:
    seconds = int(r["seconds"])
    return {
        "kills": int(r["kills"]),
        "peak": int(r["max_mass"]),
        "life": seconds,
        "top": int(r["best_rank"]) if seconds >= RANK_MIN_SECONDS else NO_RANK,
    }


def earned(life: dict[str, int] | None, totals: dict[str, int]) -> set[str]:
    out = set()
    for a in ACHIEVEMENTS:
        src = life if a.scope == "life" else totals
        if src is None:
            continue
        v = src[a.stat]
        if (v <= a.threshold) if a.lower_is_better else (v >= a.threshold):
            out.add(a.key)
    return out
