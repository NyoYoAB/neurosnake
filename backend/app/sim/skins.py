"""Skin palettes (mirrors ``frontend/src/game/sim/skins.ts``; only colours matter server-side)."""

from .config import CONFIG

SKIN_COLORS: list[list[int]] = [
    [0x3CF2C3, 0x1FB8FF],
    [0xFF7A3C, 0xFFD23C],
    [0xC45CFF, 0xFF5CA8],
    [0xA8FF3C, 0x2BD96B],
    [0xE6F7FF, 0x7CC8FF, 0x4A7DFF],
    [0xFFE14A, 0xFF4A6A],
    [0x2F5BFF, 0x16E0FF, 0x2F5BFF, 0x0F2A8C],
    [0x6B3CFF, 0x1A1040, 0x6B3CFF],
    [0xFF6B6B, 0xFFC3A0, 0xFF6B6B, 0xFFFFFF],
    [0xFF4A6A, 0xFFB04A, 0xFFE14A, 0x3CF2A0, 0x3CA8FF, 0xB05CFF],
    # unlockable (cosmetics in shared/game-config.json): never worn by bots, never used for food
    [0x0D0D1A, 0x7A5CFF, 0x0D0D1A, 0x22E0FF],  # 10 Voidglass
    [0x8A0F1F, 0xFF3B3B, 0x2A0508],  # 11 Bloodmoon
    [0x1F6B4A, 0xD4AF37, 0x1F6B4A, 0x0D3B28],  # 12 Wyrmscale
    [0xFFF3B0, 0xFFB347, 0xFF6B3C, 0xFFF3B0],  # 13 Starforge
    [0xF0F4FF, 0xB8C6FF, 0xFFFFFF, 0x8FA2FF],  # 14 Phantom Silk
    [0x2B2B2B, 0xFFCC33, 0x4A4A4A, 0xFF7A1A],  # 15 Crown of Ash
]
#: skins anyone can wear; bots and food colours draw only from these
BASE_SKINS: int = CONFIG["cosmetics"]["baseSkins"]
FOOD_COLORS = [c[0] for c in SKIN_COLORS[:BASE_SKINS]]
SKIN_COUNT = len(SKIN_COLORS)

BOT_NAMES = [
    "Vexra",
    "Nyxling",
    "Coilborn",
    "Saphrex",
    "Quillon",
    "Mirelash",
    "Zephyrus",
    "Obsidra",
    "Glimmerfang",
    "Thornwhip",
    "Lumora",
    "Kraitos",
    "Velvetine",
    "Skarn",
    "Ophidra",
    "Nebulash",
    "Driftcoil",
    "Emberly",
    "Hexwyrm",
    "Solenne",
    "Cindrix",
    "Tidecoil",
    "Briarfang",
    "Aethra",
    "Moonscale",
    "Rivenka",
    "Pyrelith",
    "Voltreen",
    "Murkspine",
    "Seraphis",
]
