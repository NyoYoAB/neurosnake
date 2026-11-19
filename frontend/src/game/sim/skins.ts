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
]

export const BOT_NAMES = [
  'Vexra', 'Nyxling', 'Coilborn', 'Saphrex', 'Quillon', 'Mirelash', 'Zephyrus', 'Obsidra',
  'Glimmerfang', 'Thornwhip', 'Lumora', 'Kraitos', 'Velvetine', 'Skarn', 'Ophidra', 'Nebulash',
  'Driftcoil', 'Emberly', 'Hexwyrm', 'Solenne', 'Cindrix', 'Tidecoil', 'Briarfang', 'Aethra',
  'Moonscale', 'Rivenka', 'Pyrelith', 'Voltreen', 'Murkspine', 'Seraphis',
]
