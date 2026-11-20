import { describe, expect, it } from 'vitest'
import { LocalSession } from '../localSession'
import { CONFIG } from './config'
import { BASE_SKINS, SKINS, UNLOCKS, ownedSkins } from './skins'

describe('cosmetics', () => {
  it('lists every unlockable after the base skins, once', () => {
    expect(BASE_SKINS).toHaveLength(CONFIG.cosmetics.baseSkins)
    expect(UNLOCKS.map((u) => u.skin).sort((a, b) => a - b)).toEqual(SKINS.slice(BASE_SKINS.length).map((s) => s.id))
    SKINS.forEach((s, i) => expect(s.id).toBe(i))
  })

  it('applies the same unlock rules as the server', () => {
    const base = BASE_SKINS.map((s) => s.id)
    const ids = (level: number, ach: string[]) => [...ownedSkins(level, new Set(ach))].sort((a, b) => a - b)
    expect(ids(1, [])).toEqual(base)
    expect(ids(3, [])).toEqual([...base, 10])
    expect(ids(10, [])).toEqual([...base, 10, 11, 12])
    expect(ids(1, ['crowned', 'heavyweight'])).toEqual([...base, 13, 15])
  })

  it('never dresses bots or food in unlockable skins', () => {
    const s = new LocalSession(7)
    const baseIds = new Set(BASE_SKINS.map((x) => x.id))
    const baseColours = new Set(BASE_SKINS.flatMap((x) => x.colors))
    expect(s.world.snakes.length).toBeGreaterThan(5)
    for (const sn of s.world.snakes) expect(baseIds.has(sn.skin)).toBe(true)
    for (const f of s.world.food.values()) if (f.kind === 0) expect(baseColours.has(f.color)).toBe(true)
  })
})
