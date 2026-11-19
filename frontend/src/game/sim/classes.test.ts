import { describe, expect, it } from 'vitest'
import { CONFIG, DT, PHANTOM, STORM, TITAN, VENOM, VIPER, classOf, lengthFor } from './config'
import { World, isActive, type Snake } from './world'
import { NO_TERRAIN } from './terrain'

function emptyWorld(): World {
  const w = new World(3)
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

/** a big snake lying along the x axis, and a small one driving into the middle of its body */
function bodyCrash(w: World, smallCls: number) {
  const big = w.spawnSnake('big', 0, false, 400, TITAN)
  place(big, 300, 0, 0)
  const small = w.spawnSnake('small', 1, false, 20, smallCls)
  const mid = big.trail[Math.floor(big.trail.length / 2)]
  place(small, mid.x, mid.y - 30, Math.PI / 2)
  return { big, small }
}

const ticks = (sec: number) => Math.round(sec * CONFIG.tickRate)

describe('abilities', () => {
  it('activate on request, run for their duration, then cool down', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('v', 0, false, 50, VIPER)
    place(s, 0, 0, 0)
    s.abilityInput = true
    w.step()
    expect(w.events.some((e) => e.type === 'ability' && e.id === s.id)).toBe(true)
    expect(isActive(s, VIPER)).toBe(true)
    for (let i = 0; i < ticks(classOf(VIPER).duration); i++) w.step()
    expect(isActive(s, VIPER)).toBe(false)
    s.abilityInput = true
    w.step()
    expect(isActive(s, VIPER)).toBe(false) // still cooling down
    expect(s.abilityCd).toBeGreaterThan(0)
  })

  it('Viper dash is much faster than a boost and burns no mass', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('v', 0, false, 100, VIPER)
    place(s, 0, 0, 0)
    s.abilityInput = true
    s.boostInput = true
    const x0 = s.trail[0].x
    w.step()
    expect(s.trail[0].x - x0).toBeCloseTo(CONFIG.snake.baseSpeed * classOf(VIPER).speedMult! * DT, 6)
    expect(s.mass).toBe(100)
  })

  it('Phantom phases through a body that would kill it', () => {
    const w = emptyWorld()
    const { small } = bodyCrash(w, PHANTOM)
    small.abilityInput = true
    for (let i = 0; i < 10; i++) w.step()
    expect(small.alive).toBe(true)
  })

  it('without the ability the same crash is fatal', () => {
    const w = emptyWorld()
    const { small } = bodyCrash(w, PHANTOM)
    for (let i = 0; i < 10; i++) w.step()
    expect(small.alive).toBe(false)
  })

  it('Titan Bulwark survives body hits and wins head-ons against bigger snakes', () => {
    const w = emptyWorld()
    const { small } = bodyCrash(w, TITAN)
    small.abilityInput = true
    for (let i = 0; i < 10; i++) w.step()
    expect(small.alive).toBe(true)

    const w2 = emptyWorld()
    const giant = w2.spawnSnake('giant', 0, false, 500, VIPER)
    const titan = w2.spawnSnake('titan', 1, false, 40, TITAN)
    place(giant, 0, 0, 0)
    place(titan, 30, 0, Math.PI)
    titan.abilityInput = true
    w2.step()
    expect(titan.alive).toBe(true)
    expect(giant.alive).toBe(false)
    expect(titan.kills).toBe(1)
  })

  it('Storm Surge devours all food in range at once', () => {
    const w = emptyWorld()
    const s = w.spawnSnake('s', 0, false, 30, STORM)
    place(s, 0, 0, 0)
    const near = Array.from({ length: 12 }, (_, i) => w.spawnFood(Math.cos(i) * 220, Math.sin(i) * 220, 2).id)
    const far = w.spawnFood(1000, 1000, 2).id // out of reach
    s.abilityInput = true
    w.step()
    expect(near.filter((id) => w.food.has(id))).toEqual([])
    expect(w.food.has(far)).toBe(true)
    expect(s.mass).toBeGreaterThanOrEqual(30 + 24)
  })

  it('Venom Corrode siphons mass from nearby rivals', () => {
    const w = emptyWorld()
    const v = w.spawnSnake('v', 0, false, 50, VENOM)
    const prey = w.spawnSnake('p', 1, false, 300, VIPER)
    place(v, 0, 0, 0)
    place(prey, 0, 120, 0)
    v.abilityInput = true
    for (let i = 0; i < 20; i++) w.step()
    expect(prey.mass).toBeLessThan(300)
    expect(v.mass).toBeGreaterThan(50)
  })

  it('Venom kills leave richer remains', () => {
    const remains = (killerCls: number) => {
      const w = emptyWorld()
      const killer = w.spawnSnake('k', 0, false, 400, killerCls)
      place(killer, 0, 0, 0)
      const victim = w.spawnSnake('v', 1, false, 200, TITAN)
      place(victim, 0, 500, 0)
      w.killSnake(victim, killer, 'body')
      return [...w.food.values()].reduce((a, f) => a + f.value, 0)
    }
    expect(remains(VENOM)).toBeGreaterThan(remains(VIPER))
  })
})
