import { describe, expect, it } from 'vitest'
import { World, type Snake } from '../sim/world'
import { NetWorld, type Snapshot } from './netWorld'

const r1 = (v: number) => Math.round(v * 10) / 10

/** Builds the snapshot the server would send for a client that sees everything. */
function snapshotOf(w: World, known: Set<number>, knownFood: Set<number>, full = false): Snapshot {
  const snap: Snapshot = { t: 's', k: w.tick, sn: [], you: null, fo: null }
  if (full) snap.full = 1
  const vis = new Set<number>()
  for (const s of w.snakes) {
    if (!s.alive) continue
    vis.add(s.id)
    const h = s.trail[0]
    const flags = (s.boosting ? 1 : 0) | (s.shieldTicks > 0 ? 2 : 0)
    if (known.has(s.id)) snap.sn.push([s.id, r1(h.x), r1(h.y), s.angle, s.mass, flags])
    else
      (snap.nw ??= []).push({
        id: s.id, n: s.name, sk: s.skin, bot: s.isBot ? 1 : 0, m: s.mass, a: s.angle, f: flags, k: s.kills, c: s.cls,
        tr: s.trail.flatMap((p) => [r1(p.x), r1(p.y)]), pv: [r1(s.prevX), r1(s.prevY)],
      })
  }
  snap.gone = [...known].filter((id) => !vis.has(id))
  known.clear()
  vis.forEach((id) => known.add(id))
  const fv = new Set<number>()
  for (const f of w.food.values()) {
    fv.add(f.id)
    if (!knownFood.has(f.id)) (snap.fa ??= []).push([f.id, r1(f.x), r1(f.y), f.r, f.value, f.color, f.born, f.kind])
  }
  snap.fr = [...knownFood].filter((id) => !fv.has(id))
  knownFood.clear()
  fv.forEach((id) => knownFood.add(id))
  snap.ev = w.events.filter((e) => e.type === 'death')
  return snap
}

function maxTrailError(a: Snake, b: Snake): number {
  const n = Math.min(a.trail.length, b.trail.length)
  let err = 0
  for (let i = 0; i < n; i++) err = Math.max(err, Math.hypot(a.trail[i].x - b.trail[i].x, a.trail[i].y - b.trail[i].y))
  return err
}

describe('NetWorld', () => {
  it('rebuilds bodies from head positions exactly like the simulation', () => {
    const w = new World(11)
    const s = w.spawnSnake('A', 1, false, 80)
    s.shieldTicks = 0
    const net = new NetWorld()
    const known = new Set<number>(), kf = new Set<number>()
    net.apply(snapshotOf(w, known, kf, true))
    for (let t = 0; t < 200; t++) {
      s.targetAngle = Math.sin(t / 15) * 2
      s.boostInput = t % 50 < 10
      if (t === 60) s.mass += 150 // a feast: the body must grow on the client too
      w.step()
      net.apply(snapshotOf(w, known, kf))
    }
    const c = net.getSnake(s.id)!
    expect(c).toBeDefined()
    expect(Math.abs(c.trail.length - s.trail.length)).toBeLessThanOrEqual(1)
    expect(maxTrailError(c, s)).toBeLessThan(0.5)
    expect(c.mass).toBeCloseTo(s.mass, 5)
    expect(net.food.size).toBe(w.food.size)
  })

  it('keeps a dead snake for one tick so its body can burst, then drops it', () => {
    const w = new World(12)
    const s = w.spawnSnake('B', 2, false, 60)
    const net = new NetWorld()
    const known = new Set<number>(), kf = new Set<number>()
    net.apply(snapshotOf(w, known, kf, true))
    w.step()
    w.killSnake(s, null, 'wall')
    w.step()
    const r = net.apply(snapshotOf(w, known, kf))
    expect(r.events.some((e) => e.type === 'death' && e.id === s.id)).toBe(true)
    expect(net.getSnake(s.id)?.alive).toBe(false)
    w.step()
    net.apply(snapshotOf(w, known, kf))
    expect(net.getSnake(s.id)).toBeUndefined()
  })

  it('full snapshots reset the mirror', () => {
    const net = new NetWorld()
    net.apply({ t: 's', k: 1, sn: [], you: null, fo: null, fa: [[1, 0, 0, 5, 1, 0xffffff, 0, 0]] })
    expect(net.food.size).toBe(1)
    net.apply({ t: 's', k: 1, sn: [], you: null, fo: null, lb: [[5, 'Old', 100, 1]], tot: 10, rk: 4, ax: [9, 0, 0, 1, 200] })
    net.apply({ t: 's', k: 2, sn: [], you: null, fo: null, full: 1 })
    expect(net.food.size).toBe(0)
    expect(net.top).toEqual([])
    expect(net.rank).toBe(0)
    expect(net.total).toBe(0)
    expect(net.apex).toBeNull()
  })

  it('reports leaderboard and rank from the server', () => {
    const net = new NetWorld()
    net.apply({ t: 's', k: 1, sn: [], you: 5, fo: 5, lb: [[5, 'Me', 120, 0], [7, 'Rival', 90, 3]], tot: 14, rk: 1 })
    expect(net.top[0]).toEqual({ id: 5, name: 'Me', mass: 120, skin: 0 })
    expect(net.total).toBe(14)
    expect(net.rank).toBe(1)
  })
})
