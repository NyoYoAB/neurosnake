import { CONFIG } from './config'
import { Rng } from './rng'

/**
 * Biome terrain: static features generated from a fixed seed, so the TypeScript sim, the
 * Python server (backend/app/sim/terrain.py) and the renderer all build the same layout
 * without sending it over the network.
 *
 * Layout: a Celestial Garden core ringed by four sectors (east Emerald Jungle, south
 * Crystal Caverns, west Volcanic Rift, north Abyssal Ocean).
 */

export const CORE = 0
export const JUNGLE = 1
export const CRYSTAL = 2
export const VOLCANIC = 3
export const ABYSS = 4

export interface Disc {
  x: number
  y: number
  r: number
}

export interface Portal extends Disc {
  /** index of the linked portal */
  to: number
}

export interface Terrain {
  /** Crystal Caverns: solid, deadly to hit */
  pillars: Disc[]
  /** Volcanic Rift: burns mass, lethal when small */
  lava: Disc[]
  /** Emerald Jungle: slows you down */
  thorns: Disc[]
  /** Abyssal Ocean: swirls your heading */
  whirlpools: Disc[]
  /** Celestial Garden: gates linking the core to the far side of the arena */
  portals: Portal[]
}

const TC = CONFIG.terrain
const R = CONFIG.worldRadius

/** 0 core, 1 jungle (east), 2 crystal (south), 3 volcanic (west), 4 abyss (north) */
export function biomeIndex(x: number, y: number): number {
  if (Math.hypot(x, y) < R * TC.coreRadius) return CORE
  const a = Math.atan2(y, x)
  const sector = Math.floor(((a + Math.PI * 2 + Math.PI / 4) % (Math.PI * 2)) / (Math.PI / 2))
  return 1 + (sector % 4)
}

/** rounded to 0.1 so tiny libm differences between engines cannot leak into the layout */
const q = (v: number) => Math.round(v * 10) / 10

export function generateTerrain(): Terrain {
  const rng = new Rng(TC.seed)
  const P = TC.portals
  const portals: Portal[] = []
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2
    portals.push({ x: q(Math.cos(a) * R * P.inner), y: q(Math.sin(a) * R * P.inner), r: P.radius, to: 2 * k + 1 })
    // the outer gate sits in the opposite sector: a true shortcut across the arena
    const b = a + Math.PI
    portals.push({ x: q(Math.cos(b) * R * P.outer), y: q(Math.sin(b) * R * P.outer), r: P.radius, to: 2 * k })
  }
  const placed: Disc[] = [...portals]
  const scatter = (sector: number, spec: { count: number; radius: number[]; maxFrac: number }): Disc[] => {
    const out: Disc[] = []
    const center = ((sector - 1) * Math.PI) / 2
    for (let i = 0; i < spec.count; i++) {
      for (let tries = 0; tries < 40; tries++) {
        const r = q(rng.range(spec.radius[0], spec.radius[1]))
        const a = center + rng.range(-1, 1) * (Math.PI / 4 - 0.12)
        const d = rng.range(R * (TC.coreRadius + 0.06), R * spec.maxFrac - r)
        const x = q(Math.cos(a) * d), y = q(Math.sin(a) * d)
        if (placed.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + TC.minGap)) continue
        const disc = { x, y, r }
        out.push(disc)
        placed.push(disc)
        break
      }
    }
    return out
  }
  const pillars = scatter(CRYSTAL, TC.pillars)
  const lava = scatter(VOLCANIC, TC.lava)
  const thorns = scatter(JUNGLE, TC.thorns)
  // whirlpools stay well clear of the wall: their swirl must not fling serpents into it
  const whirlpools = scatter(ABYSS, TC.whirlpools)
  return { pillars, lava, thorns, whirlpools, portals }
}

export const TERRAIN = generateTerrain()

/** the disc of the list that contains the point (within an extra margin), if any */
export function inside<T extends Disc>(list: T[], x: number, y: number, margin = 0): T | undefined {
  for (const d of list) if (Math.hypot(x - d.x, y - d.y) < d.r + margin) return d
  return undefined
}

/** a flat arena (unit tests of core mechanics) */
export const NO_TERRAIN: Terrain = { pillars: [], lava: [], thorns: [], whirlpools: [], portals: [] }
