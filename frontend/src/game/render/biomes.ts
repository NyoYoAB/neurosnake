import { CONFIG } from '../sim/config'

export interface Biome {
  id: string
  name: string
  color: number
  accent: number
  floor: number
}

/** Five visual regions: a celestial core ringed by four sectors. */
export const BIOMES: Biome[] = [
  { id: 'celestial', name: 'Celestial Garden', color: 0x9b6bff, accent: 0xffd27a, floor: 0x120c2e },
  { id: 'jungle', name: 'Emerald Jungle', color: 0x2bd98a, accent: 0xb6ff5c, floor: 0x061c18 },
  { id: 'crystal', name: 'Crystal Caverns', color: 0x5ce1ff, accent: 0xd29bff, floor: 0x0a1630 },
  { id: 'volcanic', name: 'Volcanic Rift', color: 0xff5a2c, accent: 0xffc23c, floor: 0x210a0a },
  { id: 'abyss', name: 'Abyssal Ocean', color: 0x2a6bff, accent: 0x1ff0d0, floor: 0x050c26 },
]

export function biomeAt(x: number, y: number): Biome {
  const d = Math.hypot(x, y)
  if (d < CONFIG.worldRadius * 0.28) return BIOMES[0]
  const a = Math.atan2(y, x) // -PI..PI
  const sector = Math.floor(((a + Math.PI * 2 + Math.PI / 4) % (Math.PI * 2)) / (Math.PI / 2))
  return BIOMES[1 + (sector % 4)]
}
