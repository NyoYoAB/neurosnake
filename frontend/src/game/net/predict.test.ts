import { describe, expect, it } from 'vitest'
import { CONFIG, DT, PHASE_DASH, TITAN, UPGRADES, VIPER, lengthFor } from '../sim/config'
import { NO_TERRAIN, TERRAIN, type Terrain } from '../sim/terrain'
import { World, type Snake } from '../sim/world'
import { MAX_PREDICT, Predictor, stepHead, type Ahead, type HeadState, type Steer } from './predict'

function worldWith(terrain: Terrain): World {
  const w = new World(3)
  w.terrain = terrain
  for (const s of [...w.snakes]) w.removeSnake(s.id)
  for (const f of [...w.food.values()]) w.removeFood(f)
  return w
}

function place(s: Snake, x: number, y: number, angle: number): void {
  const step = CONFIG.snake.baseSpeed * DT
  s.trail = []
  for (let d = 0; d <= lengthFor(s.mass) + step; d += step) s.trail.push({ x: x - Math.cos(angle) * d, y: y - Math.sin(angle) * d })
  s.trailLen = (s.trail.length - 1) * step
  s.angle = s.targetAngle = angle
  s.shieldTicks = 0
}

function headOf(s: Snake): HeadState {
  return {
    x: s.trail[0].x,
    y: s.trail[0].y,
    angle: s.angle,
    mass: s.mass,
    cls: s.cls,
    ups: s.ups,
    ability: s.abilityTicks > 0,
    phaseDash: s.mutActive === PHASE_DASH && s.mutTicks > 0,
    shield: s.shieldTicks > 0,
  }
}

/** Steers the real simulation and the predictor with the same inputs and compares every tick. */
function compare(w: World, s: Snake, steer: (i: number) => { a: number; b: boolean }, ticks: number): number {
  const h = headOf(s)
  let worst = 0
  for (let i = 0; i < ticks; i++) {
    const st = steer(i)
    s.targetAngle = st.a
    s.boostInput = st.b
    for (const f of [...w.food.values()]) w.removeFood(f) // eating is the server's business
    w.step()
    expect(s.alive).toBe(true)
    expect(stepHead(h, st, w.terrain)).toBe(true)
    worst = Math.max(worst, Math.hypot(h.x - s.trail[0].x, h.y - s.trail[0].y), Math.abs(h.angle - s.angle), Math.abs(h.mass - s.mass))
  }
  return worst
}

describe('stepHead mirrors the simulation', () => {
  it('turning, boosting and the boost drain, with upgrades', () => {
    const w = worldWith(NO_TERRAIN)
    const s = w.spawnSnake('me', 0, false, undefined, TITAN)
    s.mass = 400
    s.ups = UPGRADES.map((u) => (u.effect === 'speed' || u.effect === 'turn' || u.effect === 'drain' ? 1 : 0))
    place(s, 0, 0, 0)
    const worst = compare(w, s, (i) => ({ a: Math.sin(i * 0.3) * 2.5, b: i % 20 < 12 }), 60)
    expect(worst).toBeLessThan(1e-9)
  })

  it("Viper's dash and Phase Dash speeds", () => {
    const w = worldWith(NO_TERRAIN)
    const s = w.spawnSnake('me', 0, false, undefined, VIPER)
    s.mass = 120
    place(s, 0, 0, 1)
    s.abilityTicks = 6
    s.mutActive = PHASE_DASH
    s.mutTicks = 30
    const h = headOf(s)
    for (let i = 0; i < 5; i++) {
      // the predictor keeps the flags of the snapshot it starts from; compare while they hold
      for (const f of [...w.food.values()]) w.removeFood(f)
      s.targetAngle = 1 - i * 0.2
      w.step()
      stepHead(h, { a: 1 - i * 0.2, b: false }, w.terrain)
      h.ability = s.abilityTicks > 0
      expect(Math.hypot(h.x - s.trail[0].x, h.y - s.trail[0].y)).toBeLessThan(1e-9)
    }
  })

  it('whirlpool swirl and thorn slowdown on the real terrain', () => {
    const wp = TERRAIN.whirlpools[0]
    const w = worldWith(TERRAIN)
    const s = w.spawnSnake('me', 0, false, undefined, 2)
    s.mass = 60
    // start inside the whirlpool, heading out of it
    place(s, wp.x + wp.r * 0.3, wp.y, 0)
    expect(compare(w, s, () => ({ a: 0.4, b: false }), 25)).toBeLessThan(1e-9)

    const th = TERRAIN.thorns[0]
    const w2 = worldWith(TERRAIN)
    const s2 = w2.spawnSnake('me', 0, false, undefined, 2)
    s2.mass = 60
    place(s2, th.x - th.r * 0.5, th.y, 0)
    expect(compare(w2, s2, () => ({ a: 0, b: false }), 10)).toBeLessThan(1e-9)
  })

  it('stops at a portal instead of guessing the jump', () => {
    const p = TERRAIN.portals[0]
    const h: HeadState = { x: p.x - p.r - 4, y: p.y, angle: 0, mass: 30, cls: 2, ups: UPGRADES.map(() => 0), ability: false, phaseDash: false, shield: false }
    let entered = false
    for (let i = 0; i < 10 && !entered; i++) entered = !stepHead(h, { a: 0, b: false })
    expect(entered).toBe(true)
  })
})

function me(x: number, y: number, angle: number): Snake {
  const w = worldWith(NO_TERRAIN)
  const s = w.spawnSnake('me', 0, false, undefined, 2)
  s.mass = 50
  place(s, x, y, angle)
  return s
}

function ahead(s: Snake, iq: number, dx = 0): Ahead {
  return { heads: [], iq, head: { ...headOf(s), x: s.trail[0].x + dx } }
}

function steers(from: number, to: number, a: number): Steer[] {
  const out: Steer[] = []
  for (let c = from; c <= to; c++) out.push({ c, a, b: false })
  return out
}

describe('Predictor', () => {
  it('replays the inputs the server has not applied yet', () => {
    const s = me(0, 0, 0)
    const hist = steers(1, 10, Math.PI / 2)
    const v = new Predictor().build(s, ahead(s, 7), hist, 10, 1, 1 / 60)!
    const h = headOf(s)
    for (let i = 0; i < 3; i++) stepHead(h, { a: Math.PI / 2, b: false }, TERRAIN)
    expect(v.trail[0].x).toBeCloseTo(h.x, 9)
    expect(v.trail[0].y).toBeCloseTo(h.y, 9)
    expect(v.trail[0].y).toBeGreaterThan(0) // it already turned toward the input
    expect(v.prevX).toBe(v.trail[0].x)
    expect(v.id).toBe(s.id)
    // the rest of the body is the confirmed trail
    expect(v.trail[v.trail.length - 1]).toEqual(s.trail[s.trail.length - 1])
  })

  it('interpolates within the current client tick', () => {
    const s = me(0, 0, 0)
    const p = new Predictor()
    const at = (alpha: number) => p.build(s, ahead(s, 8), steers(1, 10, 0), 10, alpha, 0)!.trail[0].x
    const step = CONFIG.snake.baseSpeed * DT
    expect(at(0)).toBeCloseTo(step, 6)
    expect(at(0.5)).toBeCloseTo(step * 1.5, 6)
    expect(at(1)).toBeCloseTo(step * 2, 6)
  })

  it(`predicts at most ${MAX_PREDICT} ticks, and nothing without a valid ack`, () => {
    const s = me(0, 0, 0)
    const v = new Predictor().build(s, ahead(s, 0), steers(1, 40, 0), 40, 1, 0)!
    expect(v.trail[0].x).toBeCloseTo(CONFIG.snake.baseSpeed * DT * MAX_PREDICT, 6)
    expect(new Predictor().build(s, ahead(s, 41), steers(1, 40, 0), 40, 1, 0)).toBeNull()
    expect(new Predictor().build(s, null, steers(1, 40, 0), 40, 1, 0)).toBeNull()
  })

  it('eases a server correction out instead of snapping', () => {
    const s = me(0, 0, 0)
    const p = new Predictor()
    const hist = steers(1, 30, 0)
    const before = p.build(s, ahead(s, 6), hist, 10, 1, 1 / 60)!.trail[0].x
    // the server says the head is 10 units further back than we thought
    const right = (dt: number) => p.build(s, ahead(s, 6, -10), hist, 10, 1, dt)!.trail[0].x
    const first = right(1 / 60)
    expect(Math.abs(first - before)).toBeLessThan(1.5)
    let x = first
    for (let i = 0; i < 60; i++) x = right(1 / 60)
    expect(x).toBeCloseTo(before - 10, 1)
  })

  it('draws between known positions when the server already has the current tick', () => {
    const s = me(0, 0, 0)
    const step = CONFIG.snake.baseSpeed * DT
    s.prevX = -step
    s.prevY = 0
    const heads = [{ x: step, y: 0 }, { x: 2 * step, y: 0 }]
    const known: Ahead = { heads, iq: 10, head: { ...headOf(s), x: 2 * step } }
    const v = new Predictor().build(s, known, steers(1, 10, 0), 10, 0.5, 0)!
    expect(v.trail[0].x).toBeCloseTo(1.5 * step, 9)
    expect(v.trail[1]).toEqual(heads[0])
    expect(v.trail[2]).toEqual(s.trail[0])
    // nothing newer than the played snapshot: drawn between its previous head and its head
    const played = new Predictor().build(s, { heads: [], iq: 10, head: headOf(s) }, steers(1, 10, 0), 10, 0.5, 0)!
    expect(played.trail[0].x).toBeCloseTo(-0.5 * step, 9)
    expect(played.trail[1]).toEqual(s.trail[1])
  })

  it('eases out the difference when the server state replaces a predicted tick', () => {
    const s = me(0, 0, 0)
    const p = new Predictor()
    const hist = steers(1, 30, 0)
    const guess = p.build(s, ahead(s, 8), hist, 10, 1, 1 / 60)!.trail[0].x
    // the snapshot for tick 10 arrives: the server put the head 5 units short of the guess
    const step = CONFIG.snake.baseSpeed * DT
    const truth: Ahead = { heads: [{ x: step, y: 0 }, { x: 2 * step - 5, y: 0 }], iq: 10, head: { ...headOf(s), x: 2 * step - 5 } }
    const first = p.build(s, truth, hist, 10, 1, 1 / 60)!.trail[0].x
    expect(Math.abs(first - guess)).toBeLessThan(1)
    let x = first
    for (let i = 0; i < 60; i++) x = p.build(s, truth, hist, 10, 1, 1 / 60)!.trail[0].x
    expect(x).toBeCloseTo(2 * step - 5, 1)
  })

  it('snaps after a teleport', () => {
    const s = me(0, 0, 0)
    const p = new Predictor()
    const hist = steers(1, 30, 0)
    p.build(s, ahead(s, 6), hist, 10, 1, 1 / 60)
    const after = p.build(s, ahead(s, 6, -400), hist, 10, 1, 1 / 60)!.trail[0].x
    const fresh = new Predictor().build(s, ahead(s, 6, -400), hist, 10, 1, 1 / 60)!.trail[0].x
    expect(fresh).toBeLessThan(-300)
    expect(after).toBe(fresh)
  })
})
