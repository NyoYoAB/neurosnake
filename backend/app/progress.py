"""Server-authoritative progression: XP earned from a finished online life, and the level curve.

Only the server calls this, from the result it measured itself, so a client cannot claim XP.
"""

from __future__ import annotations

import math
from typing import Any

LEVEL_CAP = 100
#: lives shorter than this earn no rank bonus (spawning in a small arena and dying is not an achievement)
RANK_BONUS_MIN_SECONDS = 30


def match_xp(r: dict[str, Any]) -> int:
    """XP for one life: time survived, peak mass, kills and placement, each capped so no single stat dominates."""
    seconds = max(0, int(r["seconds"]))
    xp = min(seconds, 600) // 6  # up to 100 for ten minutes alive
    xp += min(max(0, int(r["max_mass"])), 20000) // 40  # up to 500
    xp += min(max(0, int(r["kills"])), 30) * 15  # up to 450
    if seconds >= RANK_BONUS_MIN_SECONDS:
        rank = int(r["best_rank"])
        xp += 50 if rank == 1 else 25 if rank <= 3 else 10 if rank <= 10 else 0
    return xp


def xp_to_reach(level: int) -> int:
    """Total XP needed to reach ``level`` (level 1 is free; then 100, 300, 600 ... cumulative)."""
    return 50 * level * (level - 1)


def level_info(xp: int) -> dict[str, int]:
    """Level, XP into the current level and XP the current level spans (0 at the cap)."""
    xp = max(0, int(xp))
    level = int((1 + math.sqrt(1 + xp / 12.5)) / 2)
    while level > 1 and xp_to_reach(level) > xp:  # float edges
        level -= 1
    while xp_to_reach(level + 1) <= xp:
        level += 1
    if level >= LEVEL_CAP:
        return {"level": LEVEL_CAP, "levelXp": 0, "levelNeed": 0}
    base = xp_to_reach(level)
    return {"level": level, "levelXp": xp - base, "levelNeed": xp_to_reach(level + 1) - base}
