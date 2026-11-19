import { CONFIG, DT, PHANTOM, STORM, TITAN, UPGRADES, VENOM, VIPER, classOf, lengthFor, magnetFor, radiusFor, stageFor, turnRateFor, upgradeBonus } from './config'
import { Rng, wrapAngle } from './rng'
import { IdGrid, SpatialHash } from './spatial'
import { SKINS } from './skins'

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
  dropAcc: number
  stats: SnakeStats
}

export type DeathCause = 'body' | 'head' | 'wall' | 'left'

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

const S = CONFIG.snake
const F = CONFIG.food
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

  constructor(seed = 1337) {
    this.rng = new Rng(seed)
    for (let i = 0; i < F.target; i++) this.spawnFood()
  }

  // ---------- food ----------
  spawnFood(x?: number, y?: number, value?: number, color?: number, r?: number): Food {
    if (x === undefined || y === undefined) {
      const a = this.rng.range(0, Math.PI * 2)
      const d = Math.sqrt(this.rng.next()) * (R - 40)
      x = Math.cos(a) * d
      y = Math.sin(a) * d
    }
    const v = value ?? (this.rng.next() < 0.08 ? 3 : this.rng.next() < 0.3 ? 2 : 1)
    const f: Food = {
      id: this.nextId++,
      x,
      y,
      value: v,
      r: r ?? Math.min(F.maxRadius + 6, F.minRadius + v * 1.4 + this.rng.range(0, 1.5)),
      color: color ?? this.rng.pick(SKINS).colors[0],
      born: this.tick,
    }
    this.food.set(f.id, f)
    this.foodGrid.add(f.id, f.x, f.y)
    return f
  }

  removeFood(f: Food): void {
    this.food.delete(f.id)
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
      let score = 0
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
    }
    for (const s of alive) this.moveSnake(s)
    this.siphon(alive)
    this.rebuildBodyHash(alive)

    const deaths = new Map<Snake, { killer: Snake | null; cause: 'body' | 'head' | 'wall' }>()
    for (const s of alive) {
      if (s.shieldTicks > 0) {
        s.shieldTicks--
        continue
      }
      const hit = this.checkCollision(s)
      if (hit) {
        if (hit.cause === 'head' && hit.killer) {
          // head-on: smaller snake dies, near-equal both die; an active Titan always wins
          const k = hit.killer
          const sT = isActive(s, TITAN), kT = isActive(k, TITAN)
          const a = s.mass * (1 + upgradeBonus(s.ups, 'headon')), b = k.mass * (1 + upgradeBonus(k.ups, 'headon'))
          const sDies = sT ? false : kT ? true : a <= b * 1.05
          const kDies = kT ? false : sT ? true : b <= a * 1.05
          if (sDies) deaths.set(s, hit)
          if (kDies && k.shieldTicks <= 0 && !deaths.has(k)) deaths.set(k, { killer: s, cause: 'head' })
        } else if (hit.cause === 'wall' || !isActive(s, TITAN)) {
          deaths.set(s, hit)
        }
      }
    }

    for (const s of alive) if (!deaths.has(s)) this.eat(s)

    for (const [s, d] of deaths) this.killSnake(s, d.killer, d.cause)
    for (const s of alive) if (s.abilityTicks > 0) s.abilityTicks--

    // top-up food
    let n = 0
    while (this.food.size < F.target && n++ < F.spawnPerTick) this.spawnFood()

    this.updateRanks()
    this.tick++
    this.inStep = false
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
        if (o === v || o.shieldTicks > 0 || isActive(o, PHANTOM)) continue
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

    const dash = isActive(s, VIPER)
    s.boosting = !dash && s.boostInput && s.mass > S.boostMinMass
    const speed = S.baseSpeed * (dash ? classOf(VIPER).speedMult! : s.boosting ? S.boostMultiplier : 1)
    const step = speed * DT * (1 + upgradeBonus(s.ups, 'speed'))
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
      if (s.shieldTicks > 0 || isActive(s, PHANTOM)) continue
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

  private checkCollision(s: Snake): { killer: Snake | null; cause: 'body' | 'head' | 'wall' } | null {
    const h = s.trail[0]
    const r = radiusFor(s.mass)
    if (Math.hypot(h.x, h.y) + r * 0.5 > R) return { killer: null, cause: 'wall' }
    if (isActive(s, PHANTOM)) return null // phased: passes through bodies
    let result: { killer: Snake | null; cause: 'body' | 'head' | 'wall' } | null = null
    let bestD = Infinity
    this.bodyHash.query(h.x, h.y, r + S.radiusMax, (ref) => {
      if (ref.snake === s) return
      const or = radiusFor(ref.snake.mass)
      const lim = (r + or) * S.collisionFactor
      const dx = ref.x - h.x, dy = ref.y - h.y
      const dd = dx * dx + dy * dy
      if (dd < lim * lim && dd < bestD) {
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

  killSnake(s: Snake, killer: Snake | null, cause: DeathCause): void {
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
    const total = s.mass * (killer && killer !== s && killer.cls === VENOM ? classOf(VENOM).killFoodRatio! : F.deathFoodRatio)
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
    return this.snakes.filter((s) => s.alive).sort((a, b) => b.mass - a.mass || a.id - b.id)
  }
}

export function isActive(s: { cls: number; abilityTicks: number }, cls: number): boolean {
  return s.cls === cls && s.abilityTicks > 0
}
