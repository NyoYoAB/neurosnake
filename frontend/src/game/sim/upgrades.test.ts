import { describe, expect, it } from 'vitest'
import { CONFIG, DT, UPGRADES, lengthFor } from './config'
import { World, type Snake } from './world'
import { NO_TERRAIN } from './terrain'

function emptyWorld(): World {
  const w = new World(5)
  w.terrain = NO_TERRAIN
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

const id = (key: string) => UPGRADES.find((u) => u.key === key)!.id
const hunter = CONFIG.stages[1].mass

/** feeds the snake just past the next stage threshold, then lets the offer roll */
function evolve(w: World, s: Snake, to = hunter): void {
  s.mass = to - 1
  w.spawnFood(s.trail[0].x, s.trail[0].y, 3)
  w.step() // eats and evolves
  w.step() // offer is rolled at the start of the next tick
}

describe('evolution upgrades', () => {
  it('reaching a new stage offers distinct upgrades', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false)
    place(s, 0, 0, 0)
    expect(s.offer).toEqual([])
    evolve(w, s)
    expect(s.stage).toBe(2)
    expect(s.offer).toHaveLength(CONFIG.upgradeChoices)
    expect(new Set(s.offer).size).toBe(s.offer.length)
  })

  it('picking applies the upgrade once and clears the offer', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false)
    place(s, 0, 0, 0)
    evolve(w, s)
    const chosen = s.offer[1]
    s.pickInput = 1
    w.step()
    expect(s.ups[chosen]).toBe(1)
    expect(s.offer).toEqual([])
    expect(w.events).toContainEqual({ type: 'upgrade', id: s.id, up: chosen })
    s.pickInput = 0 // nothing offered: ignored
    w.step()
    expect(s.ups.reduce((a, b) => a + b, 0)).toBe(1)
  })

  it('a stage is rewarded once per life, even after shrinking back below it', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false)
    place(s, 0, 0, 0)
    evolve(w, s)
    s.pickInput = 0
    w.step()
    s.mass = hunter - 20 // e.g. after boosting
    w.step()
    evolve(w, s)
    expect(s.offer).toEqual([])
  })

  it('skipping several stages queues one offer per stage', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false)
    place(s, 0, 0, 0)
    evolve(w, s, CONFIG.stages[3].mass) // straight to stage 4: three offers
    let picks = 0
    while (s.offer.length && picks < 10) {
      s.pickInput = 0
      w.step()
      picks++
    }
    expect(picks).toBe(3)
    expect(s.ups.reduce((a, b) => a + b, 0)).toBe(3)
  })

  it('maxed upgrades are never offered', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false)
    place(s, 0, 0, 0)
    for (const u of UPGRADES) s.ups[u.id] = u.max
    s.ups[id('swift')] = 0
    evolve(w, s)
    expect(s.offer).toEqual([id('swift')])
  })

  it('Swift Fins makes the serpent faster', () => {
    const w = emptyWorld()
    const a = w.spawnSnake('a', 0, false, 50, 2)
    const b = w.spawnSnake('b', 1, false, 50, 2)
    place(a, 0, 0, 0)
    place(b, 0, 800, 0)
    a.ups[id('swift')] = 2
    w.step()
    const base = CONFIG.snake.baseSpeed * DT
    expect(b.trail[0].x).toBeCloseTo(base, 6)
    expect(a.trail[0].x).toBeCloseTo(base * 1.16, 6)
  })

  it('Iron Scales wins a head-on against a slightly heavier serpent', () => {
    const run = (scales: number) => {
      const w = emptyWorld()
      const big = w.spawnSnake('big', 0, false, 108, 2)
      const small = w.spawnSnake('small', 1, false, 100, 2)
      place(big, 0, 0, 0)
      place(small, 30, 0, Math.PI)
      small.ups[id('scales')] = scales
      w.step()
      return { small: small.alive, big: big.alive }
    }
    expect(run(0)).toEqual({ small: false, big: true })
    expect(run(1)).toEqual({ small: true, big: false })
  })

  it('Glutton makes food worth more', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('a', 0, false, 30, 2)
    place(s, 0, 0, 0)
    s.ups[id('glutton')] = 2
    w.spawnFood(s.trail[0].x + 5, 0, 10)
    w.step()
    expect(s.mass).toBeCloseTo(30 + 10 * 1.24, 6)
  })
})
