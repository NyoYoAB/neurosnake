"""Skin palettes (mirrors ``frontend/src/game/sim/skins.ts``; only colours matter server-side)."""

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
]
FOOD_COLORS = [c[0] for c in SKIN_COLORS]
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
