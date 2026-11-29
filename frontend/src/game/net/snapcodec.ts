import type { NewSnake, Snapshot } from './netWorld'
import type { GameEvent } from '../sim/world'

// Binary snapshots: the layout is documented in backend/app/snapcodec.py. Decoded, a frame is
// the same Snapshot the JSON format gives, up to quantization (1/8 unit, 1/4096 turn, 0.1 mass).

const Q = 8
const TURN = 4096
const ABSOLUTE = 128
const SNAPSHOT = 1
const BATCH = 2
const TAU = Math.PI * 2

const text = new TextDecoder()

class Reader {
  i = 0
  private view: DataView
  constructor(readonly d: Uint8Array) {
    this.view = new DataView(d.buffer, d.byteOffset, d.byteLength)
  }
  u8(): number {
    if (this.i >= this.d.length) throw new RangeError('snapshot truncated')
    return this.d[this.i++]
  }
  u(): number {
    let v = 0, mul = 1
    for (;;) {
      const b = this.u8()
      v += (b & 0x7f) * mul
      if (b < 0x80) return v
      mul *= 128
    }
  }
  s(): number {
    const v = this.u()
    return v % 2 === 1 ? -(v + 1) / 2 : v / 2
  }
  h(): number {
    const v = this.view.getInt16(this.i, true)
    this.i += 2
    return v
  }
  c(): number {
    const v = this.d[this.i] | (this.d[this.i + 1] << 8) | (this.d[this.i + 2] << 16)
    this.i += 3
    return v
  }
  raw(n: number): Uint8Array {
    if (this.i + n > this.d.length) throw new RangeError('snapshot truncated')
    const v = this.d.subarray(this.i, this.i + n)
    this.i += n
    return v
  }
}

function angle(qa: number): number {
  const a = (qa * TAU) / TURN
  return a >= Math.PI ? a - TAU : a
}

/** The frames in one binary WebSocket message (a batch frame holds several, in order). */
export function decodeFrames(data: Uint8Array): Uint8Array[] {
  if (data[0] !== BATCH) return [data]
  const r = new Reader(data)
  r.i = 1
  const out: Uint8Array[] = []
  while (r.i < data.length) out.push(r.raw(r.u()))
  return out
}

/** Decodes snapshot frames in arrival order, keeping what this client knows of each serpent. */
export class SnapDecoder {
  /** serpent id -> [x, y, angle, mass] as last received, quantized */
  private base = new Map<number, [number, number, number, number]>()

  reset(): void {
    this.base.clear()
  }

  decode(data: Uint8Array): Snapshot {
    const r = new Reader(data)
    if (r.u8() !== SNAPSHOT) throw new Error('not a snapshot frame')
    const full = r.u8() & 1
    if (full) this.base.clear()
    const k = r.u()
    const base = this.base

    const nw: NewSnake[] = []
    for (let n = r.u(); n > 0; n--) {
      const id = r.u()
      const name = text.decode(r.raw(r.u()))
      const sk = r.u(), bot = r.u8() as 0 | 1, c = r.u(), kills = r.u(), f = r.u8()
      const qa = r.u(), qm = r.u()
      const pv: [number, number] = [r.h() / Q, r.h() / Q]
      const pts = r.u()
      let x = r.h(), y = r.h()
      base.set(id, [x, y, qa, qm])
      const tr = [x / Q, y / Q]
      for (let i = 1; i < pts; i++) {
        x += r.s()
        y += r.s()
        tr.push(x / Q, y / Q)
      }
      nw.push({ id, n: name, sk, bot, m: qm / 10, a: angle(qa), f, k: kills, c, tr, pv })
    }

    const sn: Snapshot['sn'] = []
    let id = 0
    for (let n = r.u(); n > 0; n--) {
      id += r.s() // ids as the difference from the previous row's
      const flags = r.u8()
      let q: [number, number, number, number]
      if (flags & ABSOLUTE) q = [r.h(), r.h(), r.u(), r.u()]
      else {
        const p = base.get(id)
        if (!p) throw new Error(`no baseline for serpent ${id}`)
        q = [p[0] + r.s(), p[1] + r.s(), (((p[2] + r.s()) % TURN) + TURN) % TURN, p[3] + r.s()]
      }
      base.set(id, q)
      sn.push([id, q[0] / Q, q[1] / Q, angle(q[2]), q[3] / 10, flags & ~ABSOLUTE])
    }

    const gone: number[] = []
    for (let n = r.u(); n > 0; n--) gone.push(r.u())
    for (const id of gone) base.delete(id)

    const fa: NonNullable<Snapshot['fa']> = []
    let fid = 0
    for (let n = r.u(); n > 0; n--) {
      fid += r.u() // sorted by id, as the difference from the previous one
      const x = r.h(), y = r.h(), rr = r.u(), value = r.u(), color = r.c(), age = r.s(), kind = r.u8()
      fa.push([fid, x / Q, y / Q, rr / 10, value, color, k - age, kind])
    }
    const fr: number[] = []
    fid = 0
    for (let n = r.u(); n > 0; n--) fr.push((fid += r.u()))

    const ev: GameEvent[] = []
    for (let n = r.u(); n > 0; n--) {
      const id = r.u(), foodId = r.u(), x = r.h(), y = r.h(), value = r.u(), color = r.c()
      ev.push({ type: 'eat', id, x: x / Q, y: y / Q, value, color, foodId })
    }
    const rest = JSON.parse(text.decode(r.raw(data.length - r.i))) as Partial<Snapshot>
    if (rest.ev) ev.push(...rest.ev)

    const m: Snapshot = { ...rest, t: 's', k, sn, you: rest.you ?? null, fo: rest.fo ?? null }
    delete m.ev
    if (full) m.full = 1
    if (nw.length) m.nw = nw
    if (gone.length) m.gone = gone
    if (fa.length) m.fa = fa
    if (fr.length) m.fr = fr
    if (ev.length) m.ev = ev
    return m
  }
}
