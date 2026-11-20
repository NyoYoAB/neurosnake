import { CONFIG, DT, MUTATIONS, TITAN, VIPER, classOf, turnRateFor, upgradeBonus } from '../sim/config'
import { wrapAngle } from '../sim/rng'
import { TERRAIN, inside, type Terrain } from '../sim/terrain'
import type { Point, Snake } from '../sim/world'

const S = CONFIG.snake
const TC = CONFIG.terrain

/** Most ticks drawn ahead of the server (600 ms): past that, guessing does more harm than good. */
export const MAX_PREDICT = 12
/** a correction larger than this is a teleport (portal, resync): snap instead of easing */
const SNAP_DISTANCE = 60
/** share of a correction left after one second */
const CORRECTION_LEFT_PER_SECOND = 0.0005

/** The steering the client used during one of its ticks. */
export interface Steer {
  c: number
  a: number
  b: boolean
}

/** Everything one tick of head movement depends on. */
export interface HeadState {
  x: number
  y: number
  angle: number
  mass: number
  cls: number
  ups: readonly number[]
  /** the class ability is running (Viper's dash changes speed) */
  ability: boolean
  /** Phase Dash mutation running */
  phaseDash: boolean
  shield: boolean
}

/**
 * One tick of `World.moveSnake` for the head alone, with the same order of operations: turn,
 * whirlpool swirl, speed, step, boost drain, lava burn. Food, collisions and drops are left to
 * the server. Returns false when the head enters a portal (the jump is not predicted).
 */
export function stepHead(h: HeadState, steer: { a: number; b: boolean }, terrain: Terrain = TERRAIN): boolean {
  const viper = h.cls === VIPER
  const maxTurn = turnRateFor(h.mass) * DT * (viper ? 1 + classOf(VIPER).turnBonus! : 1) * (1 + upgradeBonus(h.ups, 'turn'))
  const d = wrapAngle(wrapAngle(steer.a) - h.angle)
  h.angle = wrapAngle(h.angle + Math.max(-maxTurn, Math.min(maxTurn, d)))
  const wp = inside(terrain.whirlpools, h.x, h.y)
  if (wp) h.angle = wrapAngle(h.angle + TC.whirlpools.swirl * DT * (1 - Math.hypot(h.x - wp.x, h.y - wp.y) / wp.r))

  const dash = viper && h.ability
  const boosting = !dash && steer.b && h.mass > S.boostMinMass
  const speed = S.baseSpeed * (dash ? classOf(VIPER).speedMult! : boosting ? S.boostMultiplier : 1)
  const dashMut = h.phaseDash ? MUTATIONS.kinds[0].speedMult : 1
  const thorn = inside(terrain.thorns, h.x, h.y) ? TC.thorns.slow : 1
  const step = speed * DT * (1 + upgradeBonus(h.ups, 'speed')) * dashMut * thorn
  h.x += Math.cos(h.angle) * step
  h.y += Math.sin(h.angle) * step

  if (boosting) {
    const drain = (S.boostDrainBase + h.mass * S.boostDrainPerMass) * DT * (h.cls === TITAN ? classOf(TITAN).boostDrainMult! : 1) * (1 - upgradeBonus(h.ups, 'drain'))
    h.mass = Math.max(S.boostMinMass * 0.9, h.mass - drain)
  }
  if (!h.shield && inside(terrain.lava, h.x, h.y)) h.mass -= h.mass * TC.lava.burnPerSec * DT
  return !inside(terrain.portals, h.x, h.y)
}

interface Mark extends Point {
  a: number
  b: boolean
}

/** What the client knows about its own serpent beyond the snapshot being played. */
export interface Ahead {
  /** head positions from snapshots received but not played yet, oldest first */
  heads: Point[]
  /** the newest known server state of the head */
  head: HeadState
  /** the last client tick whose input that state includes */
  iq: number
}

/**
 * Draws your own serpent ahead in time: the newest server state plus the inputs the server has
 * not applied yet. Server corrections are eased out instead of snapping the head.
 */
export class Predictor {
  /** raw head per client tick from the last build, with the steering that produced it (NaN: the server's own state) */
  private last = new Map<number, Mark>()
  private corr = { x: 0, y: 0 }
  private view: Snake | null = null

  reset(): void {
    this.last.clear()
    this.corr.x = this.corr.y = 0
    this.view = null
  }

  /**
   * @param me      your serpent as of the snapshot being played
   * @param ahead   newer server knowledge (null: nothing to predict from)
   * @param hist    your recent inputs by client tick, oldest first
   * @param alpha   progress through the current client tick, 0..1
   * @returns the serpent to draw, or null to draw the server's copy
   */
  build(me: Snake, ahead: Ahead | null, hist: readonly Steer[], ctick: number, alpha: number, dt: number): Snake | null {
    if (!ahead || ahead.iq > ctick) {
      this.reset()
      return null
    }
    const h = { ...ahead.head }
    const first = Math.max(ahead.iq + 1, ctick - MAX_PREDICT + 1)
    const path: Point[] = [{ x: h.x, y: h.y }]
    const raw = new Map<number, Mark>([[ahead.iq, { x: h.x, y: h.y, a: NaN, b: false }]])
    for (const st of hist) {
      if (st.c < first || st.c > ctick) continue
      if (!stepHead(h, st)) break
      const p = { x: h.x, y: h.y }
      path.push(p)
      raw.set(st.c, { x: p.x, y: p.y, a: st.a, b: st.b })
    }

    // correction: how far the previous build put the newest tick both builds know. A change of
    // the newest tick's own steering is the player's, not the server's: that one shows at once.
    let dx = 0, dy = 0
    for (let c = ctick; c >= ahead.iq - MAX_PREDICT; c--) {
      const a = this.last.get(c), b = raw.get(c)
      if (a && b) {
        if (!Number.isNaN(a.a) && !Number.isNaN(b.a) && (a.a !== b.a || a.b !== b.b)) continue
        dx = a.x - b.x
        dy = a.y - b.y
        break
      }
    }
    if (Math.hypot(dx, dy) > SNAP_DISTANCE) this.corr.x = this.corr.y = 0
    else {
      this.corr.x += dx
      this.corr.y += dy
    }
    this.last = raw
    const keep = Math.pow(CORRECTION_LEFT_PER_SECOND, dt)
    this.corr.x *= keep
    this.corr.y *= keep
    if (Math.hypot(this.corr.x, this.corr.y) < 0.05) this.corr.x = this.corr.y = 0

    // the head one tick per point, oldest first: the tick before the snapshot being played, that
    // snapshot, the snapshots not played yet, then the predicted ticks. The newest point is
    // where the head is at the end of the current client tick; draw it between that and the one
    // before, as offline play does.
    const chain: Point[] = [{ x: me.prevX, y: me.prevY }, me.trail[0], ...ahead.heads, ...path.slice(1)]
    const last = chain.length - 1
    const to = chain[last], from = chain[last - 1]
    const front: Point[] = [{ x: from.x + (to.x - from.x) * alpha, y: from.y + (to.y - from.y) * alpha }]
    for (let i = last - 1; i >= 2; i--) front.push(chain[i])
    // the correction is full at the head and fades out along the drawn-ahead part, so the
    // body stays attached to the confirmed trail
    if (this.corr.x || this.corr.y) {
      const m = front.length
      for (let i = 0; i < m; i++) {
        const w = 1 - i / m
        front[i] = { x: front[i].x + this.corr.x * w, y: front[i].y + this.corr.y * w }
      }
    }
    // then the body as of the snapshot being played (without its head when the drawn head is
    // still short of it)
    const trail = front.concat(last >= 2 ? me.trail : me.trail.slice(1))
    const v = this.view ?? ({} as Snake)
    Object.assign(v, me, {
      trail,
      prevX: front[0].x,
      prevY: front[0].y,
      angle: h.angle,
      mass: h.mass,
      boosting: me.boosting,
    })
    this.view = v
    return v
  }
}
