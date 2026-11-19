import { CONFIG, ENERGY_BURST, MUTATIONS, PHANTOM, PHASE_DASH, REINFORCED, STORM, TITAN, VENOM, VIPER, classOf, radiusFor } from './config'
import { Rng, wrapAngle } from './rng'
import type { Snake, World } from './world'

/**
 * Deterministic algorithmic opponents. No learning, no external services:
 * each bot scores a fan of candidate headings by food attraction, danger and
 * hunting opportunity, with a personality seeded from the world RNG.
 */
export interface BotBrain {
  aggression: number
  caution: number
  /** ticks between decisions (reaction time) */
  think: number
  wander: number
  boostTicks: number
  goalAngle: number
}

const R = CONFIG.worldRadius
const FAN = [-1.5, -1.05, -0.65, -0.3, 0, 0.3, 0.65, 1.05, 1.5]

export function makeBrain(rng: Rng, skill = rng.next()): BotBrain {
  return {
    aggression: 0.25 + rng.next() * 0.75,
    caution: 0.6 + rng.next() * 0.8,
    think: skill > 0.66 ? 1 : skill > 0.33 ? 2 : 3,
    wander: rng.range(-Math.PI, Math.PI),
    boostTicks: 0,
    goalAngle: 0,
  }
}

/** a hazard as the bots see it: effective radius and how much they fear it */
interface Hazard {
  x: number
  y: number
  r: number
  w: number
}

/** terrain hazards near a point (pillars are deadly, lava hurts, whirlpools disorient) */
function nearHazards(world: World, x: number, y: number, range: number): Hazard[] {
  const out: Hazard[] = []
  const t = world.terrain
  const add = (list: { x: number; y: number; r: number }[], margin: number, w: number) => {
    for (const d of list) if (Math.hypot(d.x - x, d.y - y) < d.r + range) out.push({ x: d.x, y: d.y, r: d.r + margin, w })
  }
  add(t.pillars, 30, 2)
  add(t.lava, 0, 1.2)
  add(t.whirlpools, 0, 0.5)
  return out
}

function dangerAlong(world: World, me: Snake, angle: number, reach: number, r: number, hz: Hazard[]): number {
  const h = me.trail[0]
  let danger = 0
  for (const frac of [0.35, 0.7, 1]) {
    const px = h.x + Math.cos(angle) * reach * frac
    const py = h.y + Math.sin(angle) * reach * frac
    for (const z of hz) {
      const lim = z.r + r
      const dd = Math.hypot(z.x - px, z.y - py)
      if (dd < lim) danger += ((lim - dd) / lim) * (z.w / frac)
    }
    const wallGap = R - Math.hypot(px, py)
    if (wallGap < r * 2 + 30) danger += (r * 2 + 30 - wallGap) / 10 / frac
    world.bodyHash.query(px, py, r + 50, (ref) => {
      if (ref.snake === me) return
      const d = Math.hypot(ref.x - px, ref.y - py)
      const lim = r + radiusFor(ref.snake.mass) + 26
      if (d < lim) danger += ((lim - d) / lim) * (1.6 / frac)
    })
  }
  return danger
}

export function botThink(world: World, me: Snake, brain: BotBrain): void {
  if ((world.tick + me.id) % brain.think !== 0) return
  const h = me.trail[0]
  const r = radiusFor(me.mass)
  const rng = world.rng

  // --- goal: best food within sight ---
  let goal = null as number | null
  let bestFood = 0
  let foodNear = 0
  const surgeR2 = classOf(STORM).surgeRadius! ** 2
  world.queryFood(h.x, h.y, 360, (f) => {
    const dx = f.x - h.x, dy = f.y - h.y
    if (dx * dx + dy * dy < surgeR2) foodNear += f.value
    const d = Math.hypot(dx, dy) + 20
    const ahead = Math.cos(Math.atan2(dy, dx) - me.angle)
    const score = (f.value * (1.3 + ahead)) / d
    if (score > bestFood) {
      bestFood = score
      goal = Math.atan2(dy, dx)
    }
  })

  // --- hunting: cut off smaller snakes' heads ---
  let hunting = false
  if (me.mass > 30) {
    let bestPrey: Snake | null = null
    let bestD = 420 + r * 4
    for (const o of world.snakes) {
      if (!o.alive || o === me || o.shieldTicks > 0) continue
      if (o.mass * 1.25 > me.mass) continue
      const oh = o.trail[0]
      const d = Math.hypot(oh.x - h.x, oh.y - h.y)
      if (d < bestD) {
        bestD = d
        bestPrey = o
      }
    }
    if (bestPrey && rng.next() < brain.aggression) {
      const oh = bestPrey.trail[0]
      const lead = 60 + radiusFor(bestPrey.mass) * 4
      const tx = oh.x + Math.cos(bestPrey.angle) * lead
      const ty = oh.y + Math.sin(bestPrey.angle) * lead
      goal = Math.atan2(ty - h.y, tx - h.x)
      hunting = bestD < 260
    }
  }

  if (goal === null) {
    // drift toward the centre-ish when wandering, with personal bias
    if (rng.next() < 0.02) brain.wander = wrapAngle(brain.wander + rng.range(-1, 1))
    const toCenter = Math.atan2(-h.y, -h.x)
    goal = Math.hypot(h.x, h.y) > R * 0.7 ? toCenter : brain.wander
  }
  // small serpents flee energy storms; bigger ones dive in for the crystals
  if (me.mass < STORM_BRAVE) {
    for (const st of world.storms) {
      if (Math.hypot(h.x - st.x, h.y - st.y) < st.r + 140) {
        goal = Math.atan2(h.y - st.y, h.x - st.x)
        break
      }
    }
  }
  brain.goalAngle = goal

  // --- pick safest heading near the goal ---
  const reach = 70 + r * 3.2 + (me.boosting ? 60 : 0)
  const hz = nearHazards(world, h.x, h.y, reach + r + 40)
  let bestAngle = me.angle
  let bestScore = -Infinity
  let currentDanger = 0
  for (const off of FAN) {
    const a = wrapAngle(me.angle + off)
    const danger = dangerAlong(world, me, a, reach, r, hz)
    if (off === 0) currentDanger = danger
    const score = Math.cos(wrapAngle(a - goal)) * 1.2 - danger * brain.caution - Math.abs(off) * 0.08
    if (score > bestScore) {
      bestScore = score
      bestAngle = a
    }
  }
  // direct line to the goal if it is clear
  const directDanger = dangerAlong(world, me, goal, reach, r, hz)
  if (directDanger * brain.caution < 0.05 && 1.2 > bestScore) bestAngle = goal

  me.targetAngle = bestAngle

  // --- boosting: chase, or escape when cornered ---
  if (brain.boostTicks > 0) brain.boostTicks -= brain.think
  else if (me.mass > 35 && hunting && rng.next() < brain.aggression * 0.5) brain.boostTicks = 10 + rng.int(0, 20)
  else if (me.mass > 25 && currentDanger > 1.2 && rng.next() < 0.25) brain.boostTicks = 6
  me.boostInput = brain.boostTicks > 0

  // --- evolution: bots take the first upgrade offered (offers are already random) ---
  if (me.offer.length) me.pickInput = 0

  // --- class ability: simple situational triggers (only fires when off cooldown) ---
  if (me.abilityCd === 0 && me.abilityTicks === 0) {
    if (me.cls === VIPER) me.abilityInput = hunting
    else if (me.cls === PHANTOM || me.cls === TITAN) me.abilityInput = currentDanger > 1.5
    else if (me.cls === STORM) me.abilityInput = foodNear >= 14
    else if (me.cls === VENOM) {
      const vr = classOf(VENOM).radius!
      me.abilityInput = world.snakes.some((o) => o.alive && o !== me && Math.hypot(o.trail[0].x - h.x, o.trail[0].y - h.y) < vr * 0.8)
    }
  }

  // --- held mutation: use it when it matters ---
  if (me.mut === PHASE_DASH) me.mutInput = currentDanger > 1.5
  else if (me.mut === REINFORCED) me.mutInput = currentDanger > 1.0
  else if (me.mut === ENERGY_BURST) {
    const br = MUTATIONS.kinds[ENERGY_BURST].radius * 0.7
    me.mutInput = world.snakes.some((o) => o.alive && o !== me && o.mass > 40 && Math.hypot(o.trail[0].x - h.x, o.trail[0].y - h.y) < br)
  }
}

/** bots at least this heavy are not afraid of storms */
const STORM_BRAVE = 90
