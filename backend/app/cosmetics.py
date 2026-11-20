"""Unlockable cosmetics: which skins a player owns, from rules in ``shared/game-config.json``.

The client shows the same rules, but only the server decides: an unowned skin is replaced by the default.
"""

from __future__ import annotations

from collections.abc import Iterable

from .sim.config import CONFIG
from .sim.skins import BASE_SKINS, SKIN_COUNT

UNLOCKS: list[dict] = CONFIG["cosmetics"]["unlocks"]


def owned_skins(level: int, achievements: Iterable[str]) -> list[int]:
    have = set(achievements)
    out = list(range(BASE_SKINS))
    for u in UNLOCKS:
        if ("level" in u and level >= u["level"]) or ("achievement" in u and u["achievement"] in have):
            out.append(u["skin"])
    return sorted(set(out))


def allowed_skin(skin: int, owned: Iterable[int]) -> int:
    """The skin to use: the requested one if owned, else the default."""
    if 0 <= skin < BASE_SKINS:
        return skin
    return skin if skin < SKIN_COUNT and skin in set(owned) else 0
