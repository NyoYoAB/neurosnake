import raw from '../../../../shared/game-config.json'

export const CONFIG = raw
export type GameConfig = typeof raw
export const DT = 1 / CONFIG.tickRate

const S = CONFIG.snake

export function radiusFor(mass: number): number {
  return Math.min(S.radiusMax, S.radiusBase + Math.sqrt(mass) * S.radiusPerSqrtMass)
}

export function lengthFor(mass: number): number {
  return S.lengthBase + S.lengthScale * Math.pow(mass, S.lengthExponent)
}

export function turnRateFor(mass: number): number {
  const f = Math.max(S.minTurnFactor, 1 / (1 + mass / S.turnMassFalloff))
  return S.baseTurnRate * f
}

export function magnetFor(radius: number): number {
  return S.magnetBase + radius * S.magnetPerRadius
}

export function stageFor(mass: number): number {
  let stage = 1
  for (const s of CONFIG.stages) if (mass >= s.mass) stage = s.id
  return stage
}

export function stageName(stage: number): string {
  return CONFIG.stages.find((s) => s.id === stage)?.name ?? 'Hatchling'
}

/** Serpent classes and their abilities (tuning lives in shared/game-config.json). */
export const CLASSES = CONFIG.classes
export const VIPER = 0
export const PHANTOM = 1
export const TITAN = 2
export const STORM = 3
export const VENOM = 4

export function classOf(id: number): (typeof CLASSES)[number] {
  return CLASSES[id] ?? CLASSES[0]
}

/** signature colour of each class (UI and ability effects) */
export const CLASS_COLORS = [0xff7a3c, 0xb8a6ff, 0xffc24a, 0x4ad8ff, 0x9cff2e]

/** evolution upgrades offered at each new stage */
export const UPGRADES = CONFIG.upgrades
export type UpgradeEffect = 'speed' | 'turn' | 'magnet' | 'drain' | 'cooldown' | 'headon' | 'food'

/** multiplier-ready bonus: count of the upgrade with this effect × its amount */
export function upgradeBonus(ups: readonly number[], effect: UpgradeEffect): number {
  let b = 0
  for (const u of UPGRADES) if (u.effect === effect) b += (ups[u.id] ?? 0) * u.amount
  return b
}

/** energy storms and rare mutations */
export const STORMS = CONFIG.storms
export const MUTATIONS = CONFIG.mutations
export const PHASE_DASH = 0
export const REINFORCED = 1
export const ENERGY_BURST = 2
