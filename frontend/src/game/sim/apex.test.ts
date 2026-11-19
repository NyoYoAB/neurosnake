import { describe, expect, it } from 'vitest'
import { CONFIG, DT, lengthFor } from './config'
import { NO_TERRAIN } from './terrain'
import { World, type GameEvent, type Snake } from './world'

const AP = CONFIG.apex
const T = CONFIG.tickRate
const R = CONFIG.worldRadius

function world(flat = true): World {
  const w = new World(9, 0)
  if (flat) w.terrain = NO_TERRAIN
  w.nextStormTick = Infinity
  return w
}

function place(s: Snake, x: number, y: number, angle: number): void {
  const step = CONFIG.snake.baseSpeed * DT
  s.trail = []
  for (let d = 0; d <= lengthFor(s.mass) + step; d += step) s.trail.push({ x: x - Math.cos(angle) * d, y: y - Math.sin(angle) * d })
  s.trailLen = (s.trail.length - 1) * step
  s.prevX = x
  s.prevY = y
  s.angle = s.targetAngle = angle
  s.shieldTicks = 0
}

function events(w: World, type: GameEvent['type']): GameEvent[] {
  return w.events.filter((e) => e.type === type)
}

/** a serpent whose head sits on the Apex's tail, pointing away from it */
function onTail(w: World, a: Snake, mass = 40): Snake {
  const s = w.spawnSnake('biter', 0, false, mass, 2)
  const i = a.trail.length - 4
  const p = a.trail[i], q = a.trail[i - 1]
  place(s, p.x, p.y, Math.atan2(p.y - q.y, p.x - q.x) + Math.PI / 2)
  return s
}

describe('the Apex creature', () => {
  it('is announced, then rises at the rim, colossal and outside the leaderboard', () => {
    const w = world()
    const first = w.nextApexTick
    expect(first).toBeGreaterThanOrEqual(AP.firstDelay[0] * T)
    expect(first).toBeLessThanOrEqual(AP.firstDelay[1] * T)
    w.nextApexTick = w.tick + AP.warning * T + 10
    const me = w.spawnSnake('me', 0, false)
    let warned = -1
    let spawned: GameEvent | undefined
    for (let i = 0; i < AP.warning * T + 12; i++) {
      w.step()
      if (events(w, 'apex').some((e) => e.type === 'apex' && e.phase === 'warn')) warned = w.tick
      spawned ??= events(w, 'apex').find((e) => e.type === 'apex' && e.phase === 'spawn')
    }
    expect(warned).toBeGreaterThan(0)
    expect(spawned).toBeDefined()
    const a = w.apex!
    expect(a.apex).toBe(true)
    expect(a.isBot).toBe(false)
    expect(a.name).toBe(AP.name)
    expect(Math.hypot(a.trail[0].x, a.trail[0].y)).toBeGreaterThan(R * 0.7)
    expect(w.leaderboard()).not.toContain(a)
    expect(w.leaderboard()).toContain(me)
  })

  it('biting the tail is safe: the Apex shrinks, the biter grows, once per cooldown', () => {
    const w = world()
    const a = w.spawnApex(0)
    const s = onTail(w, a)
    w.step()
    const bites = events(w, 'bite')
    expect(bites).toHaveLength(1)
    expect(s.alive).toBe(true)
    expect(a.mass).toBeCloseTo(AP.mass * (1 - AP.bite), 6)
    expect(s.mass).toBeCloseTo(40 + AP.mass * AP.bite * AP.reward, 6)
    w.step()
    expect(events(w, 'bite')).toHaveLength(0) // cooldown
  })

  it('crashing into its body kills; nothing kills the Apex, not even a Titan head-on', () => {
    const w = world()
    const a = w.spawnApex(0)
    const s = w.spawnSnake('crash', 0, false, 40, 2)
    const p = a.trail[60]
    place(s, p.x, p.y, 0)
    w.step()
    expect(s.alive).toBe(false)
    expect(events(w, 'death').find((e) => e.type === 'death' && e.id === s.id)).toMatchObject({ killer: a.id, cause: 'body' })

    const t = w.spawnSnake('titan', 1, false, 400, 2)
    const h = a.trail[0]
    place(t, h.x + Math.cos(a.angle) * 30, h.y + Math.sin(a.angle) * 30, a.angle + Math.PI)
    t.abilityInput = true
    w.step()
    w.step()
    expect(a.alive).toBe(true)
  })

  it('slain below 40%: a feast for the arena and the kill for the top biter', () => {
    const w = world()
    const a = w.spawnApex(0)
    a.mass = AP.mass * AP.slainFrac + 1
    w.step() // its body shrinks to match
    const s = onTail(w, a)
    w.step()
    expect(a.alive).toBe(false)
    expect(w.apex).toBeNull()
    expect(events(w, 'apex')).toContainEqual(expect.objectContaining({ phase: 'slain', id: a.id, by: s.id }))
    expect(s.kills).toBe(1)
    const feast = [...w.food.values()].reduce((t, f) => t + f.value, 0)
    expect(feast).toBeGreaterThan(a.mass * AP.feastRatio * 0.6)
    expect(w.nextApexTick).toBeGreaterThan(w.tick + AP.interval[0] * T - 2)
  })

  it('leaves after its time, dropping nothing', () => {
    const w = world()
    const a = w.spawnApex(1)
    w.apexUntil = w.tick + 1
    w.step()
    w.step()
    expect(a.alive).toBe(false)
    expect(events(w, 'death')).toContainEqual(expect.objectContaining({ id: a.id, cause: 'left' }))
    expect(events(w, 'apex')).toContainEqual(expect.objectContaining({ phase: 'leave' }))
    expect(w.food.size).toBe(0)
  })

  it('roams the real terrain for its whole visit without leaving the arena', () => {
    const w = world(false)
    const a = w.spawnApex(2.5)
    let maxD = 0
    for (let i = 0; i < AP.duration * T - 2; i++) {
      w.step()
      maxD = Math.max(maxD, Math.hypot(a.trail[0].x, a.trail[0].y))
    }
    expect(a.alive).toBe(true)
    expect(maxD).toBeLessThan(R * 0.95)
    for (let i = 0; i < 4; i++) w.step()
    expect(a.alive).toBe(false)
  })
})
