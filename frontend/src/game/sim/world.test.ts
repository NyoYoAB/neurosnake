import { describe, expect, it } from 'vitest'
import { botThink, makeBrain } from './bots'
import { CONFIG, DT, lengthFor, radiusFor, stageFor } from './config'
import { Rng } from './rng'
import { World, type Snake } from './world'
import { NO_TERRAIN } from './terrain'

function emptyWorld(seed = 1): World {
  const w = new World(seed)
  w.terrain = NO_TERRAIN
  for (const f of [...w.food.values()]) w.removeFood(f)
  return w
}

function place(w: World, s: Snake, x: number, y: number, angle: number): void {
  const step = CONFIG.snake.baseSpeed * DT
  s.trail = []
  const len = lengthFor(s.mass)
  for (let d = 0; d <= len + step; d += step) s.trail.push({ x: x - Math.cos(angle) * d, y: y - Math.sin(angle) * d })
  s.trailLen = (s.trail.length - 1) * step
  s.angle = s.targetAngle = angle
  s.shieldTicks = 0
  void w
}

describe('rng', () => {
  it('is deterministic for a seed (matches the Python mirror)', () => {
    const a = new Rng(42), b = new Rng(42)
    const xs = Array.from({ length: 5 }, () => a.next())
    expect(xs).toEqual(Array.from({ length: 5 }, () => b.next()))
    expect(new Rng(42).next()).toBeCloseTo(0.6011037519201636, 12)
  })
})

describe('formulas', () => {
  it('radius and length grow with mass, radius capped', () => {
    expect(radiusFor(100)).toBeGreaterThan(radiusFor(10))
    expect(radiusFor(1e9)).toBe(CONFIG.snake.radiusMax)
    expect(lengthFor(1000)).toBeGreaterThan(lengthFor(100))
  })
  it('stages follow configured thresholds', () => {
    expect(stageFor(0)).toBe(1)
    expect(stageFor(60)).toBe(2)
    expect(stageFor(219)).toBe(2)
    expect(stageFor(220)).toBe(3)
    expect(stageFor(5000)).toBe(5)
  })
})

describe('movement', () => {
  it('moves the head at base speed and keeps body length bounded', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false)
    place(w, s, 0, 0, 0)
    for (let i = 0; i < 20; i++) w.step()
    expect(s.trail[0].x).toBeCloseTo(CONFIG.snake.baseSpeed * DT * 20, 3)
    expect(s.trailLen).toBeLessThan(lengthFor(s.mass) + CONFIG.snake.baseSpeed * DT * 2)
  })

  it('turns no faster than the turn rate', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false, undefined, 2) // Titan: no turning bonus
    place(w, s, 0, 0, 0)
    s.targetAngle = Math.PI / 2
    w.step()
    expect(s.angle).toBeGreaterThan(0)
    expect(s.angle).toBeLessThanOrEqual(CONFIG.snake.baseTurnRate * DT + 1e-9)
  })

  it('boosting doubles speed, drains mass and drops food', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false, 100)
    place(w, s, 0, 0, 0)
    s.boostInput = true
    const x0 = s.trail[0].x
    for (let i = 0; i < 20; i++) w.step()
    expect(s.trail[0].x - x0).toBeCloseTo(CONFIG.snake.baseSpeed * CONFIG.snake.boostMultiplier * DT * 20, 3)
    expect(s.mass).toBeLessThan(100)
    expect(w.food.size).toBeGreaterThan(0)
  })

  it('cannot boost below the minimum mass', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false, 12)
    place(w, s, 0, 0, 0)
    s.boostInput = true
    w.step()
    expect(s.boosting).toBe(false)
  })
})

describe('eating and growth', () => {
  it('eats food in reach and grows', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false)
    place(w, s, 0, 0, 0)
    w.spawnFood(30, 0, 3)
    const m = s.mass
    w.step()
    expect(s.mass).toBe(m + 3)
    expect(w.events.some((e) => e.type === 'eat')).toBe(true)
  })

  it('emits an evolve event when crossing a stage threshold', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false, 58)
    place(w, s, 0, 0, 0)
    w.spawnFood(25, 0, 5)
    w.step()
    expect(s.stage).toBe(2)
    expect(w.events).toContainEqual({ type: 'evolve', id: s.id, stage: 2 })
  })
})

describe('collisions', () => {
  it('a head hitting another body dies and the body owner gets the kill', () => {
    const w = emptyWorld()
    const wall = w.spawnSnake('wall', 0, false, 200)
    place(w, wall, 0, 0, Math.PI / 2) // body runs along x=0 from y=0 to y=-len
    const victim = w.spawnSnake('victim', 1, false, 20)
    place(w, victim, -40, -150, 0) // heading +x into the wall body
    for (let i = 0; i < 10 && victim.alive; i++) w.step()
    expect(victim.alive).toBe(false)
    expect(wall.alive).toBe(true)
    expect(wall.kills).toBe(1)
  })

  it('dead snakes turn into food worth most of their mass', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false, 300)
    place(w, s, 0, 0, 0)
    w.killSnake(s, null, 'wall')
    let total = 0
    for (const f of w.food.values()) total += f.value
    expect(total).toBeGreaterThan(300 * CONFIG.food.deathFoodRatio * 0.6)
    expect(total).toBeLessThan(300 * 1.2)
  })

  it('leaving the arena is fatal', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false)
    place(w, s, CONFIG.worldRadius - 15, 0, 0)
    for (let i = 0; i < 5; i++) w.step()
    expect(s.alive).toBe(false)
  })

  it('head-on: the bigger snake survives', () => {
    const w = emptyWorld()
    const big = w.spawnSnake('big', 0, false, 400)
    const small = w.spawnSnake('small', 1, false, 30)
    place(w, big, -60, 0, 0)
    place(w, small, 60, 0, Math.PI)
    for (let i = 0; i < 12 && small.alive; i++) w.step()
    expect(small.alive).toBe(false)
    expect(big.alive).toBe(true)
  })

  it('spawn shield prevents instant death', () => {
    const w = emptyWorld()
    const wall = w.spawnSnake('wall', 0, false, 200)
    place(w, wall, 0, 0, Math.PI / 2)
    const v = w.spawnSnake('v', 1, false, 20)
    place(w, v, -40, -150, 0)
    v.shieldTicks = 30
    for (let i = 0; i < 8; i++) w.step()
    expect(v.alive).toBe(true)
  })
})

describe('bots', () => {
  it('simulation with bots is deterministic per seed', () => {
    const run = () => {
      const w = new World(7)
      const brains = new Map<number, ReturnType<typeof makeBrain>>()
      for (let i = 0; i < 8; i++) {
        const s = w.spawnSnake('b' + i, i % 5, true, 30 + i * 20)
        brains.set(s.id, makeBrain(w.rng))
      }
      for (let t = 0; t < 400; t++) {
        for (const s of w.snakes) if (s.alive) botThink(w, s, brains.get(s.id)!)
        w.step()
      }
      return w.snakes.map((s) => [s.alive, Math.round(s.mass * 100), Math.round(s.trail[0].x)])
    }
    expect(run()).toEqual(run())
  })

  it('bots survive and grow on average (they avoid walls and eat)', () => {
    const w = new World(11)
    const brains = new Map<number, ReturnType<typeof makeBrain>>()
    for (let i = 0; i < 10; i++) {
      const s = w.spawnSnake('b' + i, 0, true)
      brains.set(s.id, makeBrain(w.rng))
    }
    for (let t = 0; t < 20 * 60; t++) {
      for (const s of w.snakes) if (s.alive) botThink(w, s, brains.get(s.id)!)
      w.step()
    }
    const alive = w.snakes.filter((s) => s.alive)
    expect(alive.length).toBeGreaterThanOrEqual(4)
    const avg = alive.reduce((a, s) => a + s.mass, 0) / alive.length
    expect(avg).toBeGreaterThan(CONFIG.snake.startMass * 2)
    const wallDeaths = w.snakes.filter((s) => !s.alive && Math.hypot(s.trail[0].x, s.trail[0].y) > CONFIG.worldRadius - 60)
    expect(wallDeaths.length).toBeLessThanOrEqual(1)
  })

  it('a full tick with 20 bots stays well under the frame budget', () => {
    const w = new World(3)
    const brains = new Map<number, ReturnType<typeof makeBrain>>()
    for (let i = 0; i < 20; i++) {
      const s = w.spawnSnake('b' + i, 0, true, 50 + i * 60)
      brains.set(s.id, makeBrain(w.rng))
    }
    const t0 = performance.now()
    const N = 200
    for (let t = 0; t < N; t++) {
      for (const s of w.snakes) if (s.alive) botThink(w, s, brains.get(s.id)!)
      w.step()
    }
    const ms = (performance.now() - t0) / N
    expect(ms).toBeLessThan(8)
  })
})
