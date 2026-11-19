import { describe, expect, it } from 'vitest'
import { CONFIG, DT, lengthFor, radiusFor } from './config'
import { ABYSS, CORE, CRYSTAL, JUNGLE, TERRAIN, VOLCANIC, biomeIndex, inside } from './terrain'
import { World, type Snake } from './world'

const TC = CONFIG.terrain
const R = CONFIG.worldRadius

function world(): World {
  const w = new World(21, 0)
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

describe('terrain layout', () => {
  it('matches the reference values shared with the Python server', () => {
    const t = TERRAIN
    expect([t.pillars.length, t.lava.length, t.thorns.length, t.whirlpools.length]).toEqual([22, 9, 12, 7])
    expect(t.pillars[0]).toEqual({ x: 276.6, y: 1546.1, r: 61.3 })
    expect(t.whirlpools[2]).toEqual({ x: 694.9, y: -1869, r: 181.1 })
    const sum = [...t.pillars, ...t.lava, ...t.thorns, ...t.whirlpools].reduce((a, d) => a + d.x * 3 + d.y * 7 + d.r, 0)
    expect(sum).toBeCloseTo(255087.2, 6)
  })

  it('each hazard sits in its biome, apart from the others and inside the arena', () => {
    const groups: [typeof TERRAIN.pillars, number][] = [
      [TERRAIN.pillars, CRYSTAL],
      [TERRAIN.lava, VOLCANIC],
      [TERRAIN.thorns, JUNGLE],
      [TERRAIN.whirlpools, ABYSS],
    ]
    const all = [...TERRAIN.portals, ...groups.flatMap(([g]) => g)]
    for (const [g, biome] of groups) for (const d of g) expect(biomeIndex(d.x, d.y)).toBe(biome)
    for (let i = 0; i < all.length; i++) {
      expect(Math.hypot(all[i].x, all[i].y) + all[i].r).toBeLessThan(R * 0.9 + 1)
      for (let j = i + 1; j < all.length; j++) {
        expect(Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y)).toBeGreaterThanOrEqual(all[i].r + all[j].r + TC.minGap - 0.2)
      }
    }
    for (const p of TERRAIN.portals) expect(TERRAIN.portals[p.to].to).toBe(TERRAIN.portals.indexOf(p))
    expect(biomeIndex(0, 0)).toBe(CORE)
  })
})

describe('terrain effects', () => {
  it('crystal pillars are deadly, even while phased', () => {
    const w = world()
    const p = TERRAIN.pillars[0]
    const s = w.spawnSnake('a', 0, false, 40, 1)
    place(s, p.x - p.r - 40, p.y, 0)
    s.abilityInput = true // Phantom Phase does not pass through crystal
    let cause = ''
    for (let i = 0; i < 10 && s.alive; i++) {
      w.step()
      for (const e of w.events) if (e.type === 'death' && e.id === s.id) cause = e.cause
    }
    expect(s.alive).toBe(false)
    expect(cause).toBe('pillar')
  })

  it('lava burns mass and kills small serpents', () => {
    const w = world()
    const l = TERRAIN.lava[0]
    const big = w.spawnSnake('big', 0, false, 300, 2)
    place(big, l.x, l.y, 0)
    big.targetAngle = big.angle
    w.step()
    expect(big.mass).toBeLessThan(300)
    expect(big.alive).toBe(true)
    const small = w.spawnSnake('small', 1, false, CONFIG.snake.startMass, 2)
    place(small, l.x, l.y + 10, Math.PI)
    w.step()
    expect(small.alive).toBe(false)
  })

  it('thorns slow you down', () => {
    const w = world()
    const t = TERRAIN.thorns[0]
    const s = w.spawnSnake('a', 0, false, 40, 2)
    place(s, t.x, t.y, 0)
    const x0 = s.trail[0].x
    w.step()
    expect(s.trail[0].x - x0).toBeCloseTo(CONFIG.snake.baseSpeed * DT * TC.thorns.slow, 6)
  })

  it('whirlpools swirl your heading', () => {
    const w = world()
    const wp = TERRAIN.whirlpools[0]
    const s = w.spawnSnake('a', 0, false, 40, 2)
    place(s, wp.x - wp.r * 0.3, wp.y, 0)
    w.step()
    expect(s.angle).toBeGreaterThan(0.01)
  })

  it('portals carry you to the linked gate with your body behind you, and do not bounce you back', () => {
    const w = world()
    const gate = TERRAIN.portals[0]
    const exit = TERRAIN.portals[gate.to]
    const s = w.spawnSnake('a', 0, false, 80, 2)
    place(s, gate.x - gate.r - 5, gate.y, 0)
    const len = s.trailLen
    for (let i = 0; i < 4 && s.warpTick < 0; i++) w.step()
    expect(s.warpTick).toBeGreaterThanOrEqual(0)
    const h = s.trail[0]
    expect(Math.hypot(h.x - exit.x, h.y - exit.y)).toBeLessThan(exit.r + radiusFor(s.mass) + 40)
    expect(s.trailLen).toBeGreaterThanOrEqual(len - 15)
    expect(w.events.some((e) => e.type === 'warp' && e.id === s.id)).toBe(true)
    // turn around into the exit gate: the cooldown holds
    s.angle = s.targetAngle = s.angle + Math.PI
    const jumped = s.warpTick
    for (let i = 0; i < 8; i++) w.step()
    expect(s.warpTick).toBe(jumped)
  })

  it('serpents never spawn inside hazards, and food never sits inside a pillar', () => {
    const w = new World(5)
    for (let i = 0; i < 150; i++) {
      const s = w.spawnSnake('s' + i, 0, true)
      const h = s.trail[0]
      expect(inside(TERRAIN.pillars, h.x, h.y, 60) ?? inside(TERRAIN.lava, h.x, h.y, 60) ?? inside(TERRAIN.portals, h.x, h.y, 60)).toBeUndefined()
      w.removeSnake(s.id)
    }
    for (const f of w.food.values()) expect(inside(TERRAIN.pillars, f.x, f.y)).toBeUndefined()
  })
})
