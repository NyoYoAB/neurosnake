import { CONFIG, DT, ENERGY_BURST, MUTATIONS, PHANTOM, PHASE_DASH, REINFORCED, STORM, STORMS, TITAN, UPGRADES, VENOM, VIPER, classOf, lengthFor, magnetFor, radiusFor, stageFor, turnRateFor, upgradeBonus } from './config'
import { Rng, wrapAngle } from './rng'
import { TERRAIN, inside, type Disc, type Terrain } from './terrain'
import { IdGrid, SpatialHash } from './spatial'
import { BASE_SKINS, SKINS } from './skins'

export interface Point {
  x: number
  y: number
}

export interface Food {
  id: number
  x: number
  y: number
  r: number
  value: number
  color: number
  /** spawn tick, used for the pop-in animation */
  born: number
  /** 0 plain, 1 mutation fragment, 2 storm crystal */
  kind: number
}

export const FOOD_PLAIN = 0
export const FOOD_FRAGMENT = 1
export const FOOD_CRYSTAL = 2

/** a drifting energy storm: drains mass inside but keeps spawning rich crystals */
export interface Storm {
  id: number
  x: number
  y: number
  vx: number
  vy: number
  r: number
  age: number
  life: number
}

export interface SnakeStats {
  bornTick: number
  maxMass: number
  foodEaten: number
  bestRank: number
}

export interface Snake {
  id: number
  name: string
  skin: number
  isBot: boolean
  alive: boolean
  /** head-first list of trail points; trail[0] is the head */
  trail: Point[]
  trailLen: number
  prevX: number
  prevY: number
  angle: number
  targetAngle: number
  boostInput: boolean
  boosting: boolean
  mass: number
  kills: number
  stage: number
  shieldTicks: number
  /** class id (0 Viper, 1 Phantom, 2 Titan, 3 Storm, 4 Venom) */
  cls: number
  /** ticks until the ability can be used again */
  abilityCd: number
  /** ticks the ability stays active */
  abilityTicks: number
  /** set by the controller; consumed every tick */
  abilityInput: boolean
  /** Storm: devour everything in surge range on this tick */
  surge: boolean
  /** upgrade counts by upgrade id */
  ups: number[]
  /** upgrade ids currently offered (empty when no choice is pending) */
  offer: number[]
  /** further offers waiting behind the current one */
  offersQueued: number
  /** highest stage reached this life (offers are only granted once per stage) */
  peakStage: number
  /** set by the controller: index into offer, -1 for none; consumed every tick */
  pickInput: number
  /** held mutation kind (-1 none) and ticks left to use it */
  mut: number
  mutHold: number
  /** running mutation effect (-1 none) and its ticks left */
  mutActive: number
  mutTicks: number
  /** set by the controller: use the held mutation; consumed every tick */
  mutInput: boolean
  /** ticks before a portal can be used again */
  portalCd: number
  /** tick of the last portal jump (-1 never); the server re-sends the whole body then */
  warpTick: number
  /** the colossal Apex creature (driven by the world, never by a player or a bot brain) */
  apex: boolean
  /** ticks before this serpent can bite the Apex again */
  biteCd: number
  dropAcc: number
  stats: SnakeStats
}

export type DeathCause = 'body' | 'head' | 'wall' | 'left' | 'pillar' | 'lava'
type HitCause = Exclude<DeathCause, 'left'>

export type GameEvent =
  | {
      type: 'death'
      id: number
      killer: number | null
      x: number
      y: number
      mass: number
      skin: number
      cause: DeathCause
      /** victim / killer names (sent by the server, which may know snakes we cannot see) */
      vn?: string
      kn?: string | null
    }
  | { type: 'eat'; id: number; x: number; y: number; value: number; color: number; foodId: number }
  | { type: 'evolve'; id: number; stage: number }
  | { type: 'spawn'; id: number }
  | { type: 'ability'; id: number; cls: number }
  | { type: 'upgrade'; id: number; up: number }
  | { type: 'mutation'; id: number; kind: number }
  | { type: 'warp'; id: number; x0: number; y0: number; x1: number; y1: number }
  | { type: 'mutate'; id: number; kind: number; x: number; y: number }
  /** a bite out of the Apex's tail: biter id, apex id, where, and the Apex's remaining share of its arrival mass */
  | { type: 'bite'; id: number; apex: number; x: number; y: number; left: number }
  /** Apex lifecycle; `by` is the top biter when slain */
  | { type: 'apex'; phase: ApexPhase; id: number; x: number; y: number; by: number | null }

export type ApexPhase = 'warn' | 'spawn' | 'slain' | 'leave'

/** what a client knows about the Apex arena-wide (HUD bar, minimap), even when it is off screen */
export interface ApexInfo {
  id: number
  x: number
  y: number
  /** remaining share of its arrival mass (it is slain below `slainFrac`) */
  left: number
  /** ticks until it leaves */
  ticks: number
}

const S = CONFIG.snake
const F = CONFIG.food
const TC = CONFIG.terrain
const AP = CONFIG.apex


const R = CONFIG.worldRadius

interface BodyRef {
  snake: Snake
  idx: number
  x: number
  y: number
}

export class World {
  readonly rng: Rng
  tick = 0
  snakes: Snake[] = []
  food = new Map<number, Food>()
  events: GameEvent[] = []
  /** events raised outside step() are delivered with the next tick */
  private queued: GameEvent[] = []
  private inStep = false
  private foodGrid = new IdGrid(128)
  bodyHash = new SpatialHash<BodyRef>(CONFIG.spatialCell)
  private refPool: BodyRef[] = []
  private nextId = 1
  storms: Storm[] = []
  /** biome hazards (a flat arena in some unit tests) */
  terrain: Terrain = TERRAIN
  /** tick at which the next storm forms */
  nextStormTick: number
  private fragments = 0
  private crystals = 0
  /** the Apex creature while it roams the arena */
  apex: Snake | null = null
  /** its mass on arrival (bites and the slain threshold are shares of it) */
  apexBase = 0
  /** tick at which it leaves if not slain */
  apexUntil = 0
  /** tick at which the next Apex arrives; a warning goes out `warning` seconds before */
  nextApexTick: number
  private apexWarned = false
  private apexAngle = 0
  /** mass each serpent has bitten off the current Apex */
  private apexBites = new Map<number, number>()
  /** set by checkCollision when the head touched the Apex's tail */
  private biteHit: Snake | null = null

  /** plain food kept in the arena (0 in tests that place food by hand) */
  readonly foodTarget: number

  constructor(seed = 1337, foodTarget: number = F.target) {
    this.rng = new Rng(seed)
    this.foodTarget = foodTarget
    for (let i = 0; i < foodTarget; i++) this.spawnFood()
    this.nextStormTick = Math.round(this.rng.range(STORMS.firstDelay[0], STORMS.firstDelay[1]) * CONFIG.tickRate)
    this.nextApexTick = Math.round(this.rng.range(AP.firstDelay[0], AP.firstDelay[1]) * CONFIG.tickRate)
  }

  // ---------- food ----------
  spawnFood(x?: number, y?: number, value?: number, color?: number, r?: number, kind = FOOD_PLAIN): Food {
    if (x === undefined || y === undefined) {
      const a = this.rng.range(0, Math.PI * 2)
      const d = Math.sqrt(this.rng.next()) * (R - 40)
      x = Math.cos(a) * d
      y = Math.sin(a) * d
    }
    const pillar = inside(this.terrain.pillars, x, y, 4)
    if (pillar) {
      const dx = x - pillar.x, dy = y - pillar.y
      const d = Math.hypot(dx, dy) || 1
      x = pillar.x + ((dx || 1) / d) * (pillar.r + 8)
      y = pillar.y + (dy / d) * (pillar.r + 8)
    }
    const v = value ?? (this.rng.next() < 0.08 ? 3 : this.rng.next() < 0.3 ? 2 : 1)
    const f: Food = {
      id: this.nextId++,
      x,
      y,
      value: v,
      r: r ?? Math.min(F.maxRadius + 6, F.minRadius + v * 1.4 + this.rng.range(0, 1.5)),
      color: color ?? this.rng.pick(BASE_SKINS).colors[0],
      born: this.tick,
      kind,
    }
    if (kind === FOOD_FRAGMENT) this.fragments++
    else if (kind === FOOD_CRYSTAL) this.crystals++
    this.food.set(f.id, f)
    this.foodGrid.add(f.id, f.x, f.y)
    return f
  }

  removeFood(f: Food): void {
    if (!this.food.delete(f.id)) return
    if (f.kind === FOOD_FRAGMENT) this.fragments--
    else if (f.kind === FOOD_CRYSTAL) this.crystals--
    this.foodGrid.remove(f.id, f.x, f.y)
  }

  queryFood(x: number, y: number, r: number, fn: (f: Food) => void): void {
    this.foodGrid.query(x, y, r, (id) => {
      const f = this.food.get(id)
      if (f) fn(f)
    })
  }

  // ---------- snakes ----------
  spawnSnake(name: string, skin: number, isBot: boolean, mass = S.startMass, cls = 0): Snake {
    const pos = this.findSpawnPoint()
    const angle = Math.atan2(-pos.y, -pos.x) + this.rng.range(-0.8, 0.8)
    const s: Snake = {
      id: this.nextId++,
      name,
      skin,
      isBot,
      alive: true,
      trail: [],
      trailLen: 0,
      prevX: pos.x,
      prevY: pos.y,
      angle,
      targetAngle: angle,
      boostInput: false,
      boosting: false,
      mass,
      kills: 0,
      stage: stageFor(mass),
      shieldTicks: S.spawnShieldTicks,
      cls: Math.max(0, Math.min(4, cls | 0)),
      abilityCd: 0,
      abilityTicks: 0,
      abilityInput: false,
      surge: false,
      ups: UPGRADES.map(() => 0),
      offer: [],
      offersQueued: 0,
      peakStage: stageFor(mass),
      pickInput: -1,
      mut: -1,
      mutHold: 0,
      mutActive: -1,
      mutTicks: 0,
      mutInput: false,
      portalCd: 0,
      warpTick: -1,
      apex: false,
      biteCd: 0,
      dropAcc: 0,
      stats: { bornTick: this.tick, maxMass: mass, foodEaten: 0, bestRank: 999 },
    }
    // lay the initial body out behind the head
    const len = lengthFor(mass)
    const step = S.baseSpeed * DT
    for (let d = 0; d <= len + step; d += step) {
      s.trail.push({ x: pos.x - Math.cos(angle) * d, y: pos.y - Math.sin(angle) * d })
    }
    s.trailLen = (s.trail.length - 1) * step
    this.snakes.push(s)
    this.emit({ type: 'spawn', id: s.id })
    return s
  }

  private findSpawnPoint(): Point {
    let best: Point = { x: 0, y: 0 }
    let bestScore = Infinity
    for (let i = 0; i < 24; i++) {
      const a = this.rng.range(0, Math.PI * 2)
      const d = Math.sqrt(this.rng.next()) * R * 0.78
      const p = { x: Math.cos(a) * d, y: Math.sin(a) * d }
      let score = this.hazardNear(p.x, p.y, 160) ? 1e6 : 0
      for (const s of this.snakes) {
        if (!s.alive) continue
        for (let j = 0; j < s.trail.length; j += 4) {
          const dx = s.trail[j].x - p.x, dy = s.trail[j].y - p.y
          const dd = dx * dx + dy * dy
          if (dd < 400 * 400) score += 1 + (400 * 400 - dd) / 4000
        }
      }
      if (score < bestScore) {
        bestScore = score
        best = p
      }
      if (score === 0) break
    }
    return best
  }

  /** near a hazard that a newborn serpent must not appear in */
  private hazardNear(x: number, y: number, margin: number): boolean {
    const t = this.terrain
    return !!(inside(t.pillars, x, y, margin) || inside(t.lava, x, y, margin) || inside(t.whirlpools, x, y, margin) || inside(t.portals, x, y, margin))
  }

  getSnake(id: number): Snake | undefined {
    return this.snakes.find((s) => s.id === id)
  }

  // ---------- simulation ----------
  private emit(e: GameEvent): void {
    ;(this.inStep ? this.events : this.queued).push(e)
  }

  step(): void {
    this.events = this.queued
    this.queued = []
    this.inStep = true
    const alive = this.snakes.filter((s) => s.alive)

    for (const s of alive) {
      this.handleUpgrade(s)
      this.triggerAbility(s)
      this.handleMutation(s, alive)
    }
    this.steerApex()
    for (const s of alive) {
      if (s.apex) this.moveApex(s)
      else this.moveSnake(s)
    }
    this.siphon(alive)
    this.rebuildBodyHash(alive)

    const deaths = new Map<Snake, { killer: Snake | null; cause: HitCause }>()
    for (const s of alive) {
      if (s.shieldTicks > 0) {
        s.shieldTicks--
        continue
      }
      const hit = this.checkCollision(s)
      if (!hit && this.biteHit) this.bite(s, this.biteHit)
      if (hit) {
        if (hit.cause === 'head' && hit.killer) {
          // head-on: smaller snake dies, near-equal both die; an active Titan always wins
          const k = hit.killer
          const sT = isActive(s, TITAN), kT = isActive(k, TITAN)
          const a = s.mass * (1 + upgradeBonus(s.ups, 'headon')), b = k.mass * (1 + upgradeBonus(k.ups, 'headon'))
          const sDies = sT ? false : kT ? true : a <= b * 1.05
          const kDies = kT ? false : sT ? true : b <= a * 1.05
          if (sDies) deaths.set(s, hit)
          if (kDies && !k.apex && k.shieldTicks <= 0 && !deaths.has(k)) deaths.set(k, { killer: s, cause: 'head' })
        } else if (hit.cause !== 'body' || !bodyProof(s)) {
          deaths.set(s, hit)
        }
      }
    }

    for (const s of alive) if (!deaths.has(s) && !s.apex) this.eat(s)

    for (const [s, d] of deaths) this.killSnake(s, d.killer, d.cause)
    for (const s of alive) {
      if (s.abilityTicks > 0) s.abilityTicks--
      if (s.mutTicks > 0 && --s.mutTicks === 0) s.mutActive = -1
      if (s.biteCd > 0) s.biteCd--
    }

    // top-up food
    let n = 0
    while (this.food.size < this.foodTarget && n++ < F.spawnPerTick) this.spawnFood()
    this.updateStorms()
    this.spawnFragments()
    this.updateApex()

    this.updateRanks()
    this.tick++
    this.inStep = false
  }

  /** Uses (or lets expire) a held mutation. */
  private handleMutation(s: Snake, alive: Snake[]): void {
    if (s.mut >= 0) {
      if (s.mutInput) {
        const kind = s.mut
        const k = MUTATIONS.kinds[kind]
        s.mut = -1
        s.mutHold = 0
        const h = s.trail[0]
        this.emit({ type: 'mutate', id: s.id, kind, x: h.x, y: h.y })
        if (kind === ENERGY_BURST) this.energyBurst(s, alive)
        else {
          s.mutActive = kind
          s.mutTicks = Math.round(k.duration * CONFIG.tickRate)
        }
      } else if (--s.mutHold <= 0) {
        s.mut = -1
        s.mutHold = 0
      }
    }
    s.mutInput = false
  }

  /** Energy Burst: knocks a share of mass off every rival nearby, scattered as food. */
  private energyBurst(s: Snake, alive: Snake[]): void {
    const k = MUTATIONS.kinds[ENERGY_BURST]
    const h = s.trail[0]
    for (const o of alive) {
      if (o === s || !o.alive || o.shieldTicks > 0 || phased(o)) continue
      const oh = o.trail[0]
      if (Math.hypot(oh.x - h.x, oh.y - h.y) > k.radius) continue
      const loss = Math.min(o.mass * k.ratio, o.mass - S.startMass)
      if (loss <= 0) continue
      o.mass -= loss
      const pieces = Math.min(8, Math.ceil(loss / 3))
      const v = Math.max(1, Math.round(loss / pieces))
      const sk = SKINS[o.skin] ?? SKINS[0]
      // scattered beyond the victim's own reach, so it cannot simply swallow it back
      const ring = radiusFor(o.mass) + 70
      for (let i = 0; i < pieces; i++) {
        const a = this.rng.range(0, Math.PI * 2)
        const d = ring + this.rng.range(0, 70)
        this.spawnFood(oh.x + Math.cos(a) * d, oh.y + Math.sin(a) * d, v, sk.colors[i % sk.colors.length])
      }
    }
  }

  /** Forms, drifts, drains and feeds energy storms. */
  private updateStorms(): void {
    const T = CONFIG.tickRate
    if (this.tick >= this.nextStormTick) {
      const a = this.rng.range(0, Math.PI * 2)
      const d = Math.sqrt(this.rng.next()) * R * 0.6
      this.spawnStorm(Math.cos(a) * d, Math.sin(a) * d, this.rng.range(STORMS.radius[0], STORMS.radius[1]))
    }
    const warm = STORMS.warmup * T, fade = STORMS.fade * T
    for (const st of this.storms) {
      st.age++
      st.x += st.vx * DT
      st.y += st.vy * DT
      const dc = Math.hypot(st.x, st.y)
      if (dc + st.r * 0.3 > R * 0.85 && dc > 0) {
        st.vx = (-st.x / dc) * STORMS.drift
        st.vy = (-st.y / dc) * STORMS.drift
      }
      if (st.age < warm || st.age > st.life - fade) continue
      // drain everything inside (never below the starting mass)
      for (const s of this.snakes) {
        if (!s.alive || s.shieldTicks > 0) continue
        const h = s.trail[0]
        if (Math.hypot(h.x - st.x, h.y - st.y) > st.r) continue
        const loss = s.mass * STORMS.drainPerSec * DT
        if (s.mass - loss >= S.startMass) s.mass -= loss
      }
      // ...but it is rich in energy crystals
      for (let i = 0; i < STORMS.foodPerTick && this.crystals < STORMS.foodCap; i++) {
        const ca = this.rng.range(0, Math.PI * 2)
        const cd = Math.sqrt(this.rng.next()) * st.r * 0.92
        const v = this.rng.int(STORMS.foodValue[0], STORMS.foodValue[1])
        const col = STORMS.colors[this.rng.int(0, STORMS.colors.length - 1)]
        this.spawnFood(st.x + Math.cos(ca) * cd, st.y + Math.sin(ca) * cd, v, col, undefined, FOOD_CRYSTAL)
      }
    }
    this.storms = this.storms.filter((st) => st.age < st.life)
  }

  /** Starts a storm now and schedules the next one after it ends. */
  spawnStorm(x: number, y: number, r: number): Storm {
    const da = this.rng.range(0, Math.PI * 2)
    const st: Storm = {
      id: this.nextId++,
      x,
      y,
      vx: Math.cos(da) * STORMS.drift,
      vy: Math.sin(da) * STORMS.drift,
      r,
      age: 0,
      life: Math.round(STORMS.duration * CONFIG.tickRate),
    }
    this.storms.push(st)
    this.nextStormTick = this.tick + st.life + Math.round(this.rng.range(STORMS.interval[0], STORMS.interval[1]) * CONFIG.tickRate)
    return st
  }

  // ---------- the Apex creature ----------

  apexInfo(): ApexInfo | null {
    const a = this.apex
    if (!a || !a.alive) return null
    return { id: a.id, x: a.trail[0].x, y: a.trail[0].y, left: a.mass / this.apexBase, ticks: Math.max(0, this.apexUntil - this.tick) }
  }

  /** Warns, spawns, ends (slain or gone) and reschedules the Apex. */
  private updateApex(): void {
    const T = CONFIG.tickRate
    const a = this.apex
    if (a) {
      const h = a.trail[0]
      if (a.mass < this.apexBase * AP.slainFrac) {
        // slain: the biter who took the most gets the kill; its body becomes a feast
        let top: Snake | null = null
        let topAmt = 0
        for (const [id, amt] of this.apexBites) {
          const b = this.getSnake(id)
          if (b && b.alive && amt > topAmt) {
            top = b
            topAmt = amt
          }
        }
        this.killSnake(a, top, 'body', AP.feastRatio)
        this.emit({ type: 'apex', phase: 'slain', id: a.id, x: h.x, y: h.y, by: top ? top.id : null })
        this.endApex()
      } else if (this.tick >= this.apexUntil) {
        // it returns to the deep, leaving nothing behind
        a.alive = false
        this.emit({ type: 'death', id: a.id, killer: null, x: h.x, y: h.y, mass: a.mass, skin: a.skin, cause: 'left' })
        this.emit({ type: 'apex', phase: 'leave', id: a.id, x: h.x, y: h.y, by: null })
        this.endApex()
      }
      return
    }
    if (!this.apexWarned && this.tick >= this.nextApexTick - Math.round(AP.warning * T)) {
      this.apexWarned = true
      this.apexAngle = this.rng.range(0, Math.PI * 2)
      const x = Math.cos(this.apexAngle) * R * 0.8, y = Math.sin(this.apexAngle) * R * 0.8
      this.emit({ type: 'apex', phase: 'warn', id: 0, x, y, by: null })
    }
    if (this.tick >= this.nextApexTick) this.spawnApex(this.apexAngle)
  }

  private endApex(): void {
    this.apex = null
    this.apexBites.clear()
    this.apexWarned = false
    this.nextApexTick = this.tick + Math.round(this.rng.range(AP.interval[0], AP.interval[1]) * CONFIG.tickRate)
  }

  /** The Apex rises at the rim (polar angle `angle`), coiled along it, and turns inward. */
  spawnApex(angle: number): Snake {
    const a = this.spawnSnake(AP.name, AP.skin, false, AP.mass, TITAN)
    a.apex = true
    a.shieldTicks = 0
    const rho = R * 0.8
    const step = S.baseSpeed * AP.speed * DT
    const n = Math.ceil(lengthFor(AP.mass) / step) + 1
    a.trail = []
    for (let i = 0; i < n; i++) {
      const t = angle - (i * step) / rho
      a.trail.push({ x: Math.cos(t) * rho, y: Math.sin(t) * rho })
    }
    a.trailLen = (n - 1) * step
    a.prevX = a.trail[0].x
    a.prevY = a.trail[0].y
    a.angle = a.targetAngle = wrapAngle(angle + Math.PI / 2 + 0.7)
    this.apex = a
    this.apexBase = a.mass
    this.apexUntil = this.tick + Math.round(AP.duration * CONFIG.tickRate)
    this.apexWarned = true
    this.apexBites.clear()
    this.emit({ type: 'apex', phase: 'spawn', id: a.id, x: a.trail[0].x, y: a.trail[0].y, by: null })
    return a
  }

  /** Hunts the nearest serpent in sight, otherwise patrols; always turns back from the rim. */
  private steerApex(): void {
    const a = this.apex
    if (!a || !a.alive || (this.tick + a.id) % 5 !== 0) return
    const h = a.trail[0]
    let prey: Snake | null = null
    let best = AP.sight
    for (const s of this.snakes) {
      if (!s.alive || s === a || s.shieldTicks > 0) continue
      const d = Math.hypot(s.trail[0].x - h.x, s.trail[0].y - h.y)
      if (d < best) {
        best = d
        prey = s
      }
    }
    let ta = prey ? Math.atan2(prey.trail[0].y - h.y, prey.trail[0].x - h.x) : Math.atan2(-h.y, -h.x) + 0.9 * Math.sin(this.tick / 80)
    const dc = Math.hypot(h.x, h.y)
    if (dc > R * 0.72) {
      const w = Math.min(1, (dc - R * 0.72) / (R * 0.12))
      ta += wrapAngle(Math.atan2(-h.y, -h.x) - ta) * w
    }
    a.targetAngle = wrapAngle(ta)
  }

  /** The Apex ignores terrain: it neither boosts, burns, slows, swirls nor warps. */
  private moveApex(s: Snake): void {
    const head = s.trail[0]
    s.prevX = head.x
    s.prevY = head.y
    const maxTurn = turnRateFor(s.mass) * DT * AP.turnMult
    const d = wrapAngle(s.targetAngle - s.angle)
    s.angle = wrapAngle(s.angle + Math.max(-maxTurn, Math.min(maxTurn, d)))
    const step = S.baseSpeed * AP.speed * DT
    s.trail.unshift({ x: head.x + Math.cos(s.angle) * step, y: head.y + Math.sin(s.angle) * step })
    s.trailLen += step
    s.boosting = false
    this.trimTrail(s)
  }

  /** A bite out of the Apex's tail: it shrinks, the biter grows. */
  private bite(s: Snake, a: Snake): void {
    if (s.biteCd > 0) return
    s.biteCd = Math.round(AP.biteCooldown * CONFIG.tickRate)
    const amount = this.apexBase * AP.bite
    a.mass -= amount
    s.mass += amount * AP.reward
    this.apexBites.set(s.id, (this.apexBites.get(s.id) ?? 0) + amount)
    const h = s.trail[0]
    this.emit({ type: 'bite', id: s.id, apex: a.id, x: h.x, y: h.y, left: a.mass / this.apexBase })
  }

  /** Keeps a few rare mutation fragments in the arena, often inside storms. */
  private spawnFragments(): void {
    if (this.fragments >= MUTATIONS.fragments || this.rng.next() >= MUTATIONS.spawnChance) return
    let x: number, y: number
    const st = this.storms[0]
    if (st && this.rng.next() < MUTATIONS.inStormChance) {
      const a = this.rng.range(0, Math.PI * 2)
      const d = Math.sqrt(this.rng.next()) * st.r * 0.8
      x = st.x + Math.cos(a) * d
      y = st.y + Math.sin(a) * d
    } else {
      const a = this.rng.range(0, Math.PI * 2)
      const d = Math.sqrt(this.rng.next()) * (R - 80)
      x = Math.cos(a) * d
      y = Math.sin(a) * d
    }
    this.spawnFood(x, y, MUTATIONS.fragmentValue, MUTATIONS.color, MUTATIONS.fragmentRadius, FOOD_FRAGMENT)
  }

  /** Applies a chosen upgrade and rolls the next pending offer. */
  private handleUpgrade(s: Snake): void {
    const pick = s.pickInput
    s.pickInput = -1
    if (pick >= 0 && pick < s.offer.length) {
      const up = s.offer[pick]
      s.ups[up]++
      s.offer = []
      this.emit({ type: 'upgrade', id: s.id, up })
    }
    if (s.offer.length === 0 && s.offersQueued > 0) {
      s.offersQueued--
      s.offer = this.rollOffer(s)
    }
  }

  /** Up to `upgradeChoices` distinct upgrades that are not yet maxed (partial Fisher-Yates). */
  private rollOffer(s: Snake): number[] {
    const pool = UPGRADES.filter((u) => s.ups[u.id] < u.max).map((u) => u.id)
    const n = Math.min(CONFIG.upgradeChoices, pool.length)
    for (let i = 0; i < n; i++) {
      const j = this.rng.int(i, pool.length - 1)
      const t = pool[i]
      pool[i] = pool[j]
      pool[j] = t
    }
    return pool.slice(0, n)
  }

  /** Starts the class ability when requested and off cooldown. */
  private triggerAbility(s: Snake): void {
    if (s.abilityCd > 0) s.abilityCd--
    if (s.abilityInput && s.abilityCd === 0 && s.abilityTicks === 0) {
      const c = classOf(s.cls)
      s.abilityTicks = Math.round(c.duration * CONFIG.tickRate)
      s.abilityCd = Math.round(c.cooldown * CONFIG.tickRate * (1 - upgradeBonus(s.ups, 'cooldown')))
      if (s.cls === STORM) s.surge = true
      this.emit({ type: 'ability', id: s.id, cls: s.cls })
    }
    s.abilityInput = false
  }

  /** Venom's Corrode: drains rivals near its head and absorbs part of it. */
  private siphon(alive: Snake[]): void {
    const c = classOf(VENOM)
    for (const v of alive) {
      if (!isActive(v, VENOM)) continue
      const h = v.trail[0]
      for (const o of alive) {
        if (o === v || o.shieldTicks > 0 || phased(o)) continue
        const oh = o.trail[0]
        if (Math.hypot(oh.x - h.x, oh.y - h.y) > c.radius!) continue
        const d = o.mass * c.drainPerSec! * DT
        if (o.mass - d < S.startMass) continue
        o.mass -= d
        v.mass += d * c.siphonRatio!
      }
    }
  }

  private moveSnake(s: Snake): void {
    const head = s.trail[0]
    s.prevX = head.x
    s.prevY = head.y

    const maxTurn = turnRateFor(s.mass) * DT * (s.cls === VIPER ? 1 + classOf(VIPER).turnBonus! : 1) * (1 + upgradeBonus(s.ups, 'turn'))
    const d = wrapAngle(s.targetAngle - s.angle)
    s.angle = wrapAngle(s.angle + Math.max(-maxTurn, Math.min(maxTurn, d)))
    const wp = inside(this.terrain.whirlpools, head.x, head.y)
    if (wp) s.angle = wrapAngle(s.angle + TC.whirlpools.swirl * DT * (1 - Math.hypot(head.x - wp.x, head.y - wp.y) / wp.r))

    const dash = isActive(s, VIPER)
    s.boosting = !dash && s.boostInput && s.mass > S.boostMinMass
    const speed = S.baseSpeed * (dash ? classOf(VIPER).speedMult! : s.boosting ? S.boostMultiplier : 1)
    const dashMut = s.mutActive === PHASE_DASH && s.mutTicks > 0 ? MUTATIONS.kinds[PHASE_DASH].speedMult : 1
    const thorn = inside(this.terrain.thorns, head.x, head.y) ? TC.thorns.slow : 1
    const step = speed * DT * (1 + upgradeBonus(s.ups, 'speed')) * dashMut * thorn
    const nx = head.x + Math.cos(s.angle) * step
    const ny = head.y + Math.sin(s.angle) * step
    s.trail.unshift({ x: nx, y: ny })
    s.trailLen += step

    if (s.boosting) {
      const drain = (S.boostDrainBase + s.mass * S.boostDrainPerMass) * DT * (s.cls === TITAN ? classOf(TITAN).boostDrainMult! : 1) * (1 - upgradeBonus(s.ups, 'drain'))
      s.mass = Math.max(S.boostMinMass * 0.9, s.mass - drain)
      s.dropAcc += drain * F.boostDropRatio
      if (s.dropAcc >= 1) {
        const tail = s.trail[s.trail.length - 1]
        const v = Math.floor(s.dropAcc)
        s.dropAcc -= v
        const sk = SKINS[s.skin] ?? SKINS[0]
        this.spawnFood(
          tail.x + this.rng.range(-6, 6),
          tail.y + this.rng.range(-6, 6),
          v,
          sk.colors[this.rng.int(0, sk.colors.length - 1)],
        )
      }
    }
    this.trimTrail(s)
    if (s.shieldTicks <= 0 && inside(this.terrain.lava, nx, ny)) s.mass -= s.mass * TC.lava.burnPerSec * DT
    if (s.portalCd > 0) s.portalCd--
    else {
      const gate = inside(this.terrain.portals, nx, ny)
      if (gate) this.warp(s, this.terrain.portals[gate.to])
    }
  }

  /** Portal jump: the serpent re-emerges from the linked gate, body laid out behind it. */
  private warp(s: Snake, exit: Disc): void {
    const h = s.trail[0]
    const x0 = h.x, y0 = h.y
    const out = exit.r + radiusFor(s.mass) + 12
    const hx = exit.x + Math.cos(s.angle) * out
    const hy = exit.y + Math.sin(s.angle) * out
    const step = S.baseSpeed * DT
    const n = Math.max(2, Math.ceil(s.trailLen / step) + 1)
    s.trail = []
    for (let i = 0; i < n; i++) s.trail.push({ x: hx - Math.cos(s.angle) * step * i, y: hy - Math.sin(s.angle) * step * i })
    s.trailLen = (n - 1) * step
    s.prevX = hx
    s.prevY = hy
    s.portalCd = Math.round(TC.portals.cooldown * CONFIG.tickRate)
    s.warpTick = this.tick
    this.emit({ type: 'warp', id: s.id, x0, y0, x1: hx, y1: hy })
  }

  private trimTrail(s: Snake): void {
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

  private rebuildBodyHash(alive: Snake[]): void {
    this.bodyHash.clear()
    let used = 0
    for (const s of alive) {
      if (s.shieldTicks > 0 || phased(s)) continue
      const r = radiusFor(s.mass)
      const stride = Math.max(1, Math.floor(r / 14))
      for (let i = 0; i < s.trail.length; i += stride) {
        let ref = this.refPool[used]
        if (!ref) ref = this.refPool[used] = { snake: s, idx: 0, x: 0, y: 0 }
        ref.snake = s
        ref.idx = i
        ref.x = s.trail[i].x
        ref.y = s.trail[i].y
        used++
        this.bodyHash.insert(ref.x, ref.y, ref)
      }
    }
  }

  private checkCollision(s: Snake): { killer: Snake | null; cause: HitCause } | null {
    this.biteHit = null
    if (s.apex) return null // nothing can crash the Apex: it can only be bitten down
    const h = s.trail[0]
    const r = radiusFor(s.mass)
    if (Math.hypot(h.x, h.y) + r * 0.5 > R) return { killer: null, cause: 'wall' }
    if (inside(this.terrain.pillars, h.x, h.y, r * 0.5)) return { killer: null, cause: 'pillar' }
    if (s.mass <= TC.lava.lethalMass && inside(this.terrain.lava, h.x, h.y)) return { killer: null, cause: 'lava' }
    if (phased(s)) return null // phased: passes through bodies
    let result: { killer: Snake | null; cause: HitCause } | null = null
    let bestD = Infinity
    this.bodyHash.query(h.x, h.y, r + S.radiusMax, (ref) => {
      if (ref.snake === s) return
      const or = radiusFor(ref.snake.mass)
      const lim = (r + or) * S.collisionFactor
      const dx = ref.x - h.x, dy = ref.y - h.y
      const dd = dx * dx + dy * dy
      if (dd >= lim * lim) return
      if (ref.snake.apex && ref.idx >= ref.snake.trail.length * (1 - AP.tailFrac)) {
        this.biteHit = ref.snake // the tail is the Apex's weak point: biting it is safe
        return
      }
      if (dd < bestD) {
        bestD = dd
        const headZone = Math.max(2, Math.ceil(or / 10))
        result = { killer: ref.snake, cause: ref.idx < headZone ? 'head' : 'body' }
      }
    })
    return result
  }

  private eat(s: Snake): void {
    const h = s.trail[0]
    const r = radiusFor(s.mass)
    let reach = r + magnetFor(r) * (s.cls === STORM ? classOf(STORM).magnetMult! : 1) * (1 + upgradeBonus(s.ups, 'magnet'))
    if (s.surge) {
      reach = Math.max(reach, classOf(STORM).surgeRadius!)
      s.surge = false
    }
    const eaten: Food[] = []
    this.queryFood(h.x, h.y, reach + F.maxRadius, (f) => {
      const dx = f.x - h.x, dy = f.y - h.y
      const lim = reach + f.r
      if (dx * dx + dy * dy < lim * lim) eaten.push(f)
    })
    const worth = 1 + upgradeBonus(s.ups, 'food')
    for (const f of eaten) {
      this.removeFood(f)
      s.mass += f.value * worth
      s.stats.foodEaten += f.value
      if (f.kind === FOOD_FRAGMENT) {
        s.mut = this.rng.int(0, MUTATIONS.kinds.length - 1)
        s.mutHold = Math.round(MUTATIONS.hold * CONFIG.tickRate)
        this.emit({ type: 'mutation', id: s.id, kind: s.mut })
      }
      this.emit({ type: 'eat', id: s.id, x: f.x, y: f.y, value: f.value, color: f.color, foodId: f.id })
    }
    if (s.mass > s.stats.maxMass) s.stats.maxMass = s.mass
    const st = stageFor(s.mass)
    if (st > s.stage) this.emit({ type: 'evolve', id: s.id, stage: st })
    s.stage = st
    if (st > s.peakStage) {
      s.offersQueued += st - s.peakStage
      s.peakStage = st
    }
  }

  killSnake(s: Snake, killer: Snake | null, cause: DeathCause, foodRatio?: number): void {
    if (!s.alive) return
    s.alive = false
    const h = s.trail[0]
    if (killer && killer !== s) killer.kills++
    this.emit({
      type: 'death',
      id: s.id,
      killer: killer && killer !== s ? killer.id : null,
      x: h.x,
      y: h.y,
      mass: s.mass,
      skin: s.skin,
      cause,
    })
    // body turns into a trail of glowing remains
    const total = s.mass * (foodRatio ?? (killer && killer !== s && killer.cls === VENOM ? classOf(VENOM).killFoodRatio! : F.deathFoodRatio))
    const sk = SKINS[s.skin] ?? SKINS[0]
    const r = radiusFor(s.mass)
    const stride = Math.max(1, Math.floor(r / 8))
    const pieces = Math.max(1, Math.ceil(s.trail.length / stride))
    const per = total / pieces
    for (let i = 0; i < s.trail.length; i += stride) {
      const p = s.trail[i]
      const v = Math.max(1, Math.round(per * this.rng.range(0.7, 1.3)))
      const fx = p.x + this.rng.range(-r * 0.6, r * 0.6)
      const fy = p.y + this.rng.range(-r * 0.6, r * 0.6)
      if (Math.hypot(fx, fy) > R - 10) continue
      this.spawnFood(fx, fy, v, sk.colors[(i / stride) % sk.colors.length | 0], Math.min(16, 5 + Math.sqrt(v) * 2.2))
    }
  }

  removeSnake(id: number): void {
    this.snakes = this.snakes.filter((s) => s.id !== id)
  }

  private updateRanks(): void {
    const ranked = this.leaderboard()
    ranked.forEach((s, i) => {
      if (i + 1 < s.stats.bestRank) s.stats.bestRank = i + 1
    })
  }

  leaderboard(): Snake[] {
    return this.snakes.filter((s) => s.alive && !s.apex).sort((a, b) => b.mass - a.mass || a.id - b.id)
  }
}

export function isActive(s: { cls: number; abilityTicks: number }, cls: number): boolean {
  return s.cls === cls && s.abilityTicks > 0
}

type Effects = { cls: number; abilityTicks: number; mutActive: number; mutTicks: number }

/** passes through bodies (Phantom Phase or the Phase Dash mutation) */
export function phased(s: Effects): boolean {
  return isActive(s, PHANTOM) || (s.mutActive === PHASE_DASH && s.mutTicks > 0)
}

/** survives body crashes (Titan Bulwark or Reinforced Scales) */
export function bodyProof(s: Effects): boolean {
  return isActive(s, TITAN) || (s.mutActive === REINFORCED && s.mutTicks > 0)
}
