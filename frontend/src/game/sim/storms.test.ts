import { describe, expect, it } from 'vitest'
import { CONFIG, DT, ENERGY_BURST, MUTATIONS, PHASE_DASH, REINFORCED, STORMS, TITAN, lengthFor } from './config'
import { FOOD_CRYSTAL, FOOD_FRAGMENT, World, phased, type Snake } from './world'
import { NO_TERRAIN } from './terrain'

function emptyWorld(): World {
  const w = new World(9, 0)
  w.terrain = NO_TERRAIN
  w.nextStormTick = Infinity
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

const T = CONFIG.tickRate
const steps = (w: World, n: number) => {
  for (let i = 0; i < n; i++) w.step()
}

describe('energy storms', () => {
  it('the first storm forms on schedule, lives for its duration, then the next is scheduled', () => {
    const w = new World(9)
    expect(w.nextStormTick).toBeGreaterThanOrEqual(STORMS.firstDelay[0] * T)
    expect(w.nextStormTick).toBeLessThanOrEqual(STORMS.firstDelay[1] * T)
    w.tick = w.nextStormTick
    w.step()
    expect(w.storms).toHaveLength(1)
    const st = w.storms[0]
    expect(st.r).toBeGreaterThanOrEqual(STORMS.radius[0])
    expect(w.nextStormTick).toBeGreaterThan(w.tick + st.life - 2)
    steps(w, st.life)
    expect(w.storms).toHaveLength(0)
  })

  it('drains serpents inside once warmed up, never below the starting mass', () => {
    const w = emptyWorld()
    const st = w.spawnStorm(0, 0, 900)
    st.vx = st.vy = 0
    const inside = w.spawnSnake('in', 0, false, 200, TITAN)
    const outside = w.spawnSnake('out', 1, false, 200, TITAN)
    place(inside, -600, 0, 0)
    place(outside, 0, 1800, 0)
    steps(w, STORMS.warmup * T - 1)
    expect(inside.mass).toBe(200) // warm-up: harmless
    steps(w, T)
    expect(inside.mass).toBeLessThan(200)
    expect(outside.mass).toBe(200)
    const tiny = w.spawnSnake('tiny', 2, false, CONFIG.snake.startMass, TITAN)
    place(tiny, 0, -100, Math.PI)
    steps(w, 5)
    expect(tiny.mass).toBe(CONFIG.snake.startMass)
  })

  it('spawns rich crystals inside, up to a cap', () => {
    const w = emptyWorld()
    const st = w.spawnStorm(1000, 0, 450)
    st.vx = st.vy = 0
    steps(w, STORMS.warmup * T + 200)
    const crystals = [...w.food.values()].filter((f) => f.kind === FOOD_CRYSTAL)
    expect(crystals.length).toBe(Math.min(STORMS.foodCap, 200 * STORMS.foodPerTick + STORMS.foodPerTick))
    for (const f of crystals) {
      expect(Math.hypot(f.x - st.x, f.y - st.y)).toBeLessThanOrEqual(st.r)
      expect(f.value).toBeGreaterThanOrEqual(STORMS.foodValue[0])
    }
  })
})

describe('mutations', () => {
  function withMutation(kind: number) {
    const w = emptyWorld()
    const s = w.spawnSnake('m', 0, false, 60, TITAN)
    place(s, 0, 0, 0)
    s.mut = kind
    s.mutHold = MUTATIONS.hold * T
    return { w, s }
  }

  it('eating a fragment grants a mutation to hold', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('m', 0, false, 60, TITAN)
    place(s, 0, 0, 0)
    w.spawnFood(s.trail[0].x + 5, 0, MUTATIONS.fragmentValue, MUTATIONS.color, MUTATIONS.fragmentRadius, FOOD_FRAGMENT)
    w.step()
    expect(s.mut).toBeGreaterThanOrEqual(0)
    expect(w.events.some((e) => e.type === 'mutation' && e.id === s.id)).toBe(true)
  })

  it('an unused mutation expires', () => {
    const { w, s } = withMutation(REINFORCED)
    s.mutHold = 5
    steps(w, 4)
    expect(s.mut).toBe(REINFORCED)
    w.step()
    expect(s.mut).toBe(-1)
  })

  it('fragments keep appearing up to the target count', () => {
    const w = emptyWorld()
    steps(w, 3000)
    expect([...w.food.values()].filter((f) => f.kind === FOOD_FRAGMENT).length).toBe(MUTATIONS.fragments)
  })

  it('Phase Dash: faster and passes through bodies', () => {
    const { w, s } = withMutation(PHASE_DASH)
    const wall = w.spawnSnake('wall', 1, false, 400, TITAN)
    place(wall, 300, 60, 0)
    place(s, wall.trail[Math.floor(wall.trail.length / 2)].x, 30, Math.PI / 2)
    s.mutInput = true
    w.step()
    expect(phased(s)).toBe(true)
    steps(w, 8)
    expect(s.alive).toBe(true)
  })

  it('Reinforced Scales: survives a body crash', () => {
    const { w, s } = withMutation(REINFORCED)
    const wall = w.spawnSnake('wall', 1, false, 400, TITAN)
    place(wall, 300, 60, 0)
    s.cls = 0 // not a Titan: the mutation alone must protect it
    place(s, wall.trail[Math.floor(wall.trail.length / 2)].x, 30, Math.PI / 2)
    s.mutInput = true
    steps(w, 8)
    expect(s.alive).toBe(true)
  })

  it('Energy Burst: knocks mass off nearby rivals as food', () => {
    const { w, s } = withMutation(ENERGY_BURST)
    const near = w.spawnSnake('near', 1, false, 300, TITAN)
    const far = w.spawnSnake('far', 2, false, 300, TITAN)
    place(near, 0, 150, 0)
    place(far, 0, 1500, 0)
    s.mutInput = true
    w.step()
    expect(near.mass).toBeCloseTo(300 * (1 - MUTATIONS.kinds[ENERGY_BURST].ratio), 0)
    expect(far.mass).toBe(300)
    expect(w.food.size).toBeGreaterThan(0)
    expect(s.mut).toBe(-1)
  })
})
