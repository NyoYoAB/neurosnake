"""Biome terrain (mirrors ``frontend/src/game/sim/terrain.ts``).

Static features generated from a fixed seed, so the server, the TypeScript sim and the
renderer all build the same layout without sending it over the network.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .config import CONFIG, WORLD_RADIUS
from .rng import Rng

CORE, JUNGLE, CRYSTAL, VOLCANIC, ABYSS = 0, 1, 2, 3, 4

TC = CONFIG["terrain"]
R = WORLD_RADIUS


@dataclass(slots=True, frozen=True)
class Disc:
    x: float
    y: float
    r: float
    #: linked portal index (portals only)
    to: int = -1


@dataclass(slots=True, frozen=True)
class Terrain:
    pillars: list[Disc]
    lava: list[Disc]
    thorns: list[Disc]
    whirlpools: list[Disc]
    portals: list[Disc]


def biome_index(x: float, y: float) -> int:
    """0 core, 1 jungle (east), 2 crystal (south), 3 volcanic (west), 4 abyss (north)."""
    if math.hypot(x, y) < R * TC["coreRadius"]:
        return CORE
    a = math.atan2(y, x)
    sector = math.floor(((a + math.pi * 2 + math.pi / 4) % (math.pi * 2)) / (math.pi / 2))
    return 1 + (sector % 4)


def _q(v: float) -> float:
    """Rounded to 0.1 like the TypeScript (JavaScript Math.round semantics)."""
    return math.floor(v * 10 + 0.5) / 10


def generate_terrain() -> Terrain:
    rng = Rng(TC["seed"])
    p = TC["portals"]
    portals: list[Disc] = []
    for k in range(4):
        a = k * math.pi / 2
        portals.append(Disc(_q(math.cos(a) * R * p["inner"]), _q(math.sin(a) * R * p["inner"]), p["radius"], 2 * k + 1))
        b = a + math.pi
        portals.append(Disc(_q(math.cos(b) * R * p["outer"]), _q(math.sin(b) * R * p["outer"]), p["radius"], 2 * k))
    placed: list[Disc] = list(portals)

    def scatter(sector: int, spec: dict) -> list[Disc]:
        out: list[Disc] = []
        center = (sector - 1) * math.pi / 2
        for _ in range(spec["count"]):
            for _tries in range(40):
                r = _q(rng.range(spec["radius"][0], spec["radius"][1]))
                a = center + rng.range(-1, 1) * (math.pi / 4 - 0.12)
                d = rng.range(R * (TC["coreRadius"] + 0.06), R * spec["maxFrac"] - r)
                x, y = _q(math.cos(a) * d), _q(math.sin(a) * d)
                if any(math.hypot(o.x - x, o.y - y) < o.r + r + TC["minGap"] for o in placed):
                    continue
                disc = Disc(x, y, r)
                out.append(disc)
                placed.append(disc)
                break
        return out

    pillars = scatter(CRYSTAL, TC["pillars"])
    lava = scatter(VOLCANIC, TC["lava"])
    thorns = scatter(JUNGLE, TC["thorns"])
    # whirlpools stay well clear of the wall: their swirl must not fling serpents into it
    whirlpools = scatter(ABYSS, TC["whirlpools"])
    return Terrain(pillars, lava, thorns, whirlpools, portals)


TERRAIN = generate_terrain()


def inside(items: list[Disc], x: float, y: float, margin: float = 0) -> Disc | None:
    for d in items:
        if math.hypot(x - d.x, y - d.y) < d.r + margin:
            return d
    return None


#: a flat arena (unit tests of core mechanics)
NO_TERRAIN = Terrain([], [], [], [], [])
