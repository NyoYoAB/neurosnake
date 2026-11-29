import { describe, expect, it } from 'vitest'
import fixture from '../../../../shared/fixtures/snapshots.json'
import { NetWorld, type Snapshot } from './netWorld'
import { SnapDecoder, decodeFrames } from './snapcodec'

// The fixture is written by backend/tests/test_snapcodec.py: snapshots from a busy server room
// packed by the server's encoder, and the same snapshots as the server's own decoder reads them.

function bytes(b64: string): Uint8Array {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

const expected = fixture.expected as unknown as Snapshot[]

describe('binary snapshots', () => {
  it('decode exactly as the server reads them', () => {
    const frames = decodeFrames(bytes(fixture.bin))
    expect(frames.length).toBe(expected.length)
    const dec = new SnapDecoder()
    const got = frames.map((f) => dec.decode(f))
    expect(got).toEqual(expected)
    // the fixture exercises every section
    expect(got[0].full).toBe(1)
    expect(got[0].nw!.length).toBeGreaterThan(5)
    expect(got.slice(1).some((s) => s.sn.length > 5)).toBe(true)
    expect(got.some((s) => s.fa?.length)).toBe(true)
    expect(got.some((s) => s.fr?.length)).toBe(true)
    expect(got.some((s) => s.ev?.some((e) => e.type === 'eat'))).toBe(true)
    expect(got.some((s) => s.lb)).toBe(true)
  })

  it('feed the world mirror like JSON snapshots do', () => {
    const dec = new SnapDecoder()
    const a = new NetWorld()
    const b = new NetWorld()
    for (const [i, f] of decodeFrames(bytes(fixture.bin)).entries()) {
      a.apply(dec.decode(f))
      b.apply(structuredClone(expected[i]))
    }
    expect(a.snakes.length).toBeGreaterThan(5)
    expect(a.snakes.map((s) => [s.id, s.trail[0], s.mass, s.angle])).toEqual(b.snakes.map((s) => [s.id, s.trail[0], s.mass, s.angle]))
    expect([...a.food.keys()].sort()).toEqual([...b.food.keys()].sort())
  })

  it('needs the earlier frames: a head change without its baseline is refused', () => {
    const frames = decodeFrames(bytes(fixture.bin))
    expect(expected[1].sn.length).toBeGreaterThan(0)
    const fresh = new SnapDecoder()
    expect(() => fresh.decode(frames[1])).toThrow(/baseline/)
    // a full resync starts over without one
    expect(fresh.decode(frames[0]).full).toBe(1)
  })

  it('rejects a truncated frame', () => {
    const f = decodeFrames(bytes(fixture.bin))[0]
    expect(() => new SnapDecoder().decode(f.subarray(0, 40))).toThrow()
  })
})
