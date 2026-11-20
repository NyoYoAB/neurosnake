import { CONFIG } from './config'

export interface Skin {
  id: number
  name: string
  colors: number[]
  glow: number
  eye: number
}

/** Original NeuroSnake palette: luminous bio-neon on deep indigo. */
export const SKINS: Skin[] = [
  { id: 0, name: 'Aurora', colors: [0x3cf2c3, 0x1fb8ff], glow: 0x3cf2c3, eye: 0x0b1030 },
  { id: 1, name: 'Ember', colors: [0xff7a3c, 0xffd23c], glow: 0xff8a3c, eye: 0x2a0b05 },
  { id: 2, name: 'Orchid', colors: [0xc45cff, 0xff5ca8], glow: 0xd06cff, eye: 0x1a0626 },
  { id: 3, name: 'Toxin', colors: [0xa8ff3c, 0x2bd96b], glow: 0x9cff4a, eye: 0x071a04 },
  { id: 4, name: 'Glacier', colors: [0xe6f7ff, 0x7cc8ff, 0x4a7dff], glow: 0x9ad8ff, eye: 0x061026 },
  { id: 5, name: 'Solar', colors: [0xffe14a, 0xff4a6a], glow: 0xffb04a, eye: 0x260608 },
  { id: 6, name: 'Abyss', colors: [0x2f5bff, 0x16e0ff, 0x2f5bff, 0x0f2a8c], glow: 0x2ab8ff, eye: 0xe8fbff },
  { id: 7, name: 'Nightshade', colors: [0x6b3cff, 0x1a1040, 0x6b3cff], glow: 0x8a5cff, eye: 0xffd23c },
  { id: 8, name: 'Coral', colors: [0xff6b6b, 0xffc3a0, 0xff6b6b, 0xffffff], glow: 0xff8f8f, eye: 0x2a0606 },
  { id: 9, name: 'Prism', colors: [0xff4a6a, 0xffb04a, 0xffe14a, 0x3cf2a0, 0x3ca8ff, 0xb05cff], glow: 0xffffff, eye: 0x101018 },
  // unlockable (see cosmetics in shared/game-config.json): never worn by bots, never used for food
  { id: 10, name: 'Voidglass', colors: [0x0d0d1a, 0x7a5cff, 0x0d0d1a, 0x22e0ff], glow: 0x9a7cff, eye: 0xffffff },
  { id: 11, name: 'Bloodmoon', colors: [0x8a0f1f, 0xff3b3b, 0x2a0508], glow: 0xff3b3b, eye: 0xffe14a },
  { id: 12, name: 'Wyrmscale', colors: [0x1f6b4a, 0xd4af37, 0x1f6b4a, 0x0d3b28], glow: 0xd4af37, eye: 0x0b0b0b },
  { id: 13, name: 'Starforge', colors: [0xfff3b0, 0xffb347, 0xff6b3c, 0xfff3b0], glow: 0xffd27a, eye: 0x2a1200 },
  { id: 14, name: 'Phantom Silk', colors: [0xf0f4ff, 0xb8c6ff, 0xffffff, 0x8fa2ff], glow: 0xdfe6ff, eye: 0x3a2a6b },
  { id: 15, name: 'Crown of Ash', colors: [0x2b2b2b, 0xffcc33, 0x4a4a4a, 0xff7a1a], glow: 0xffcc33, eye: 0xff3b3b },
]

/** skins anyone can wear; bots and food colours draw only from these */
export const BASE_SKINS = SKINS.slice(0, CONFIG.cosmetics.baseSkins)

export type Unlock = { skin: number; level?: number; achievement?: string }
export const UNLOCKS: Unlock[] = CONFIG.cosmetics.unlocks

/** Skins this player may wear, from their level and achievements (the server checks the same rules). */
export function ownedSkins(level: number, achievements: ReadonlySet<string>): Set<number> {
  const out = new Set(BASE_SKINS.map((s) => s.id))
  for (const u of UNLOCKS) {
    if ((u.level !== undefined && level >= u.level) || (u.achievement !== undefined && achievements.has(u.achievement))) out.add(u.skin)
  }
  return out
}

export const BOT_NAMES = [
  'Vexra', 'Nyxling', 'Coilborn', 'Saphrex', 'Quillon', 'Mirelash', 'Zephyrus', 'Obsidra',
  'Glimmerfang', 'Thornwhip', 'Lumora', 'Kraitos', 'Velvetine', 'Skarn', 'Ophidra', 'Nebulash',
  'Driftcoil', 'Emberly', 'Hexwyrm', 'Solenne', 'Cindrix', 'Tidecoil', 'Briarfang', 'Aethra',
  'Moonscale', 'Rivenka', 'Pyrelith', 'Voltreen', 'Murkspine', 'Seraphis',
]
