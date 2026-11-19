"""Shared tuning numbers (``shared/game-config.json``) and the derived formulas.

Mirrors ``frontend/src/game/sim/config.ts`` exactly.
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from typing import Any


def _config_path() -> Path:
    env = os.environ.get("NS_GAME_CONFIG")
    if env:
        return Path(env)
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "shared" / "game-config.json"
        if candidate.exists():
            return candidate
    raise FileNotFoundError("shared/game-config.json not found; set NS_GAME_CONFIG")


CONFIG: dict[str, Any] = json.loads(_config_path().read_text(encoding="utf-8"))
TICK_RATE: int = CONFIG["tickRate"]
DT: float = 1 / TICK_RATE
WORLD_RADIUS: float = CONFIG["worldRadius"]
S: dict[str, Any] = CONFIG["snake"]
F: dict[str, Any] = CONFIG["food"]
STAGES: list[dict[str, Any]] = CONFIG["stages"]


def radius_for(mass: float) -> float:
    return min(S["radiusMax"], S["radiusBase"] + math.sqrt(mass) * S["radiusPerSqrtMass"])


def length_for(mass: float) -> float:
    return S["lengthBase"] + S["lengthScale"] * mass ** S["lengthExponent"]


def turn_rate_for(mass: float) -> float:
    f = max(S["minTurnFactor"], 1 / (1 + mass / S["turnMassFalloff"]))
    return S["baseTurnRate"] * f


def magnet_for(radius: float) -> float:
    return S["magnetBase"] + radius * S["magnetPerRadius"]


def stage_for(mass: float) -> int:
    stage = 1
    for s in STAGES:
        if mass >= s["mass"]:
            stage = s["id"]
    return stage


#: serpent classes and abilities (mirrors CLASSES in config.ts)
CLASSES: list[dict[str, Any]] = CONFIG["classes"]
VIPER, PHANTOM, TITAN, STORM, VENOM = 0, 1, 2, 3, 4


def class_of(cls: int) -> dict[str, Any]:
    return CLASSES[cls] if 0 <= cls < len(CLASSES) else CLASSES[0]


#: evolution upgrades offered at each new stage (mirrors UPGRADES in config.ts)
UPGRADES: list[dict[str, Any]] = CONFIG["upgrades"]
UPGRADE_CHOICES: int = CONFIG["upgradeChoices"]


def upgrade_bonus(ups: list[int], effect: str) -> float:
    b = 0.0
    for u in UPGRADES:
        if u["effect"] == effect:
            b += ups[u["id"]] * u["amount"]
    return b


#: energy storms and rare mutations (mirrors STORMS / MUTATIONS in config.ts)
STORMS: dict[str, Any] = CONFIG["storms"]
MUTATIONS: dict[str, Any] = CONFIG["mutations"]
PHASE_DASH, REINFORCED, ENERGY_BURST = 0, 1, 2
