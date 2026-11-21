import { CONFIG, UPGRADES, lengthFor, stageFor } from '../sim/config'
import { IdGrid } from '../sim/spatial'
import type { ApexInfo, DeathCause, Food, GameEvent, Snake, Storm } from '../sim/world'

/** Snapshot sent by the server every tick (see backend/app/room.py). */
export interface Snapshot {
  t: 's'
  k: number
  full?: 1
  /** known snakes: [id, x, y, angle, mass, flags(1 boost, 2 shield, 4 ability active, 8 phased by mutation, 16 reinforced)] */
  sn: [number, number, number, number, number, number][]
  /** snakes entering view, with their whole trail */
  nw?: NewSnake[]
  gone?: number[]
  /** food added: [id, x, y, r, value, color, bornTick, kind] */
  fa?: [number, number, number, number, number, number, number, number][]
  /** energy storms: [id, x, y, r, age, life] */
  st?: [number, number, number, number, number, number][]
  /** the Apex, arena-wide: [id, x, y, share of arrival mass left, ticks until it leaves] */
  ax?: [number, number, number, number, number]
  /** your mutation: [held kind or -1, ticks left to use it, running kind or -1, ticks left] */
  mu?: [number, number, number, number]
  fr?: number[]
  ev?: ServerEvent[]
  you: number | null
  fo: number | null
  /** the last client input tick this snapshot includes (for prediction) */
  iq?: number
  kl?: number
  /** your ability: [cooldown ticks, active ticks] */
  ab?: [number, number]
  /** your upgrade counts by upgrade id */
  up?: number[]
  /** upgrade ids you are being offered (absent: no pending choice) */
  of?: number[]
  dead?: DeadInfo
  lb?: [number, string, number, number][]
  tot?: number
  rk?: number
}

export interface NewSnake {
  id: number
  n: string
  sk: number
  bot: 0 | 1
  m: number
  a: number
  f: number
  k: number
  /** class id */
  c: number
  tr: number[]
  pv: [number, number]
}

export interface DeadInfo {
  id: number
  killer: string | null
  cause: DeathCause
  maxMass: number
  finalMass: number
  kills: number
  seconds: number
  bestRank: number
  /** XP the server awarded for this life (absent when it was not recorded) */
  xp?: number
}

type ServerEvent = GameEvent

export interface RankEntry {
  id: number
  name: string
  mass: number
  skin: number
}

/**
 * Client-side mirror of the server arena, rebuilt from snapshots. Bodies are reconstructed
 * from head positions with the same trail-trimming rule the server uses.
 */
export class NetWorld {
  tick = 0
  snakes: Snake[] = []
  food = new Map<number, Food>()
  storms: Storm[] = []
  apex: ApexInfo | null = null
  youId: number | null = null
  focusId: number | null = null
  top: RankEntry[] = []
  total = 0
  rank = 0
  private byId = new Map<number, Snake>()
  private grid = new IdGrid(128)

  queryFood(x: number, y: number, r: number, fn: (f: Food) => void): void {
    this.grid.query(x, y, r, (id) => {
      const f = this.food.get(id)
      if (f) fn(f)
    })
  }

  getSnake(id: number): Snake | undefined {
    return this.byId.get(id)
  }

  /** Visible snakes ordered by mass (the global ranking lives in `top`). */
  leaderboard(): Snake[] {
    return this.snakes.filter((s) => s.alive).sort((a, b) => b.mass - a.mass || a.id - b.id)
  }

  removeSnake(id: number): void {
    this.snakes = this.snakes.filter((s) => s.id !== id)
    this.byId.delete(id)
  }

  reset(): void {
    this.snakes = []
    this.byId.clear()
    for (const f of this.food.values()) this.grid.remove(f.id, f.x, f.y)
    this.food.clear()
    this.storms = []
    this.apex = null
    this.youId = null
    this.focusId = null
    this.top = []
    this.total = 0
    this.rank = 0
  }

  /** Applies one tick; returns the events to play, plus the death report if we died. */
  apply(m: Snapshot): { events: GameEvent[]; dead: DeadInfo | null } {
    // snakes that died last tick were kept one tick for death effects
    if (this.snakes.some((s) => !s.alive)) {
      for (const s of this.snakes) if (!s.alive) this.byId.delete(s.id)
      this.snakes = this.snakes.filter((s) => s.alive)
    }
    if (m.full) this.reset()

    for (const n of m.nw ?? []) this.addSnake(n, m.k)
    for (const [id, x, y, a, mass, flags] of m.sn) {
      const s = this.byId.get(id)
      if (!s) continue
      const h = s.trail[0]
      s.prevX = h.x
      s.prevY = h.y
      s.trail.unshift({ x, y })
      s.trailLen += Math.hypot(x - h.x, y - h.y)
      s.angle = a
      s.mass = mass
      s.boosting = (flags & 1) !== 0
      s.shieldTicks = flags & 2 ? 1 : 0
      s.abilityTicks = flags & 4 ? 1 : 0
      s.mutActive = flags & 8 ? 0 : flags & 16 ? 1 : -1
      s.mutTicks = flags & 24 ? 1 : 0
      s.stage = stageFor(mass)
      if (mass > s.stats.maxMass) s.stats.maxMass = mass
      trim(s)
    }
    const events: GameEvent[] = []
    for (const e of m.ev ?? []) {
      if (e.type === 'death') {
        const s = this.byId.get(e.id)
        if (s) s.alive = false
        if (e.killer != null) {
          const k = this.byId.get(e.killer)
          if (k) k.kills++
        }
      }
      events.push(e)
    }
    for (const id of m.gone ?? []) {
      const s = this.byId.get(id)
      // a snake that just died stays one more tick so its body can burst into particles
      if (s && s.alive) this.removeSnake(id)
    }
    for (const [id, x, y, r, value, color, born, kind] of m.fa ?? []) {
      if (this.food.has(id)) continue
      this.food.set(id, { id, x, y, r, value, color, born, kind: kind ?? 0 })
      this.grid.add(id, x, y)
    }
    for (const id of m.fr ?? []) {
      const f = this.food.get(id)
      if (!f) continue
      this.food.delete(id)
      this.grid.remove(id, f.x, f.y)
    }
    this.storms = (m.st ?? []).map(([id, x, y, r, age, life]) => ({ id, x, y, r, age, life, vx: 0, vy: 0 }))
    this.apex = m.ax ? { id: m.ax[0], x: m.ax[1], y: m.ax[2], left: m.ax[3], ticks: m.ax[4] } : null
    this.tick = m.k
    this.youId = m.you
    this.focusId = m.fo
    if (m.you != null) {
      const me = this.byId.get(m.you)
      if (me && m.kl != null) me.kills = m.kl
      if (me && m.ab) {
        me.abilityCd = m.ab[0]
        me.abilityTicks = m.ab[1]
      }
      if (me && m.up) me.ups = m.up
      if (me && m.mu) [me.mut, me.mutHold, me.mutActive, me.mutTicks] = m.mu
      if (me) me.offer = m.of ?? []
    }
    if (m.lb) {
      this.top = m.lb.map(([id, name, mass, skin]) => ({ id, name, mass, skin }))
      this.total = m.tot ?? this.top.length
      this.rank = m.rk ?? 0
    }
    return { events, dead: m.dead ?? null }
  }

  private addSnake(n: NewSnake, tick: number): void {
    const trail = []
    for (let i = 0; i + 1 < n.tr.length; i += 2) trail.push({ x: n.tr[i], y: n.tr[i + 1] })
    if (trail.length === 0) return
    let len = 0
    for (let i = 1; i < trail.length; i++) len += Math.hypot(trail[i].x - trail[i - 1].x, trail[i].y - trail[i - 1].y)
    const existing = this.byId.get(n.id)
    if (existing) this.removeSnake(n.id)
    const s: Snake = {
      id: n.id,
      name: n.n,
      skin: n.sk,
      isBot: n.bot === 1,
      alive: true,
      trail,
      trailLen: len,
      prevX: n.pv[0],
      prevY: n.pv[1],
      angle: n.a,
      targetAngle: n.a,
      boostInput: false,
      boosting: (n.f & 1) !== 0,
      mass: n.m,
      kills: n.k,
      stage: stageFor(n.m),
      shieldTicks: n.f & 2 ? 1 : 0,
      cls: n.c ?? 0,
      abilityCd: 0,
      abilityTicks: n.f & 4 ? 1 : 0,
      abilityInput: false,
      surge: false,
      ups: UPGRADES.map(() => 0),
      offer: [],
      offersQueued: 0,
      peakStage: 1,
      pickInput: -1,
      mut: -1,
      mutHold: 0,
      mutActive: n.f & 8 ? 0 : n.f & 16 ? 1 : -1,
      mutTicks: n.f & 24 ? 1 : 0,
      mutInput: false,
      portalCd: 0,
      warpTick: -1,
      apex: (n.f & 32) !== 0,
      biteCd: 0,
      dropAcc: 0,
      stats: { bornTick: tick, maxMass: existing?.stats.maxMass ?? n.m, foodEaten: 0, bestRank: 999 },
    }
    this.snakes.push(s)
    this.byId.set(s.id, s)
  }
}

function trim(s: Snake): void {
  const L = lengthFor(s.mass)
  const t = s.trail
  while (t.length > 2) {
    const a = t[t.length - 1], b = t[t.length - 2]
    const seg = Math.hypot(a.x - b.x, a.y - b.y)
    if (s.trailLen - seg < L) break
    t.pop()
    s.trailLen -= seg
  }
}

export const TICK_SECONDS = 1 / CONFIG.tickRate
