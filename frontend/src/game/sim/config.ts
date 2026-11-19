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
