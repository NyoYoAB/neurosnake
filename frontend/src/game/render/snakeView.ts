import { Container, Sprite, Text } from 'pixi.js'
import { CLASS_COLORS, CONFIG, PHANTOM, lengthFor, radiusFor } from '../sim/config'
import { SKINS } from '../sim/skins'
import type { Point } from '../sim/world'
import { hsl, lerpColor, shade } from './color'
import { getTextures } from './textures'

export interface RSnake {
  id: number
  name: string
  skin: number
  trail: Point[]
  prevX: number
  prevY: number
  mass: number
  angle: number
  boosting: boolean
  stage: number
  shieldTicks: number
  alive: boolean
  cls: number
  abilityTicks: number
  mutActive: number
  mutTicks: number
  /** the Apex creature (drawn as a dark colossus with a golden tail) */
  apex?: boolean
}

const MAX_SAMPLES = 260

/** Procedural serpent: glossy tinted scales sampled along the trail, with stage-specific anatomy. */
export class SnakeView {
  readonly root = new Container()
  private glowLayer = new Container()
  private bodyLayer = new Container()
  private detailLayer = new Container()
  private headLayer = new Container()
  private bodies: Sprite[] = []
  private glows: Sprite[] = []
  private details: Sprite[] = []
  private head: Sprite
  private headGlow: Sprite
  private eyes: Sprite[] = []
  private pupils: Sprite[] = []
  private horns: Sprite[] = []
  private aura: Sprite
  private label: Text
  displayMass: number
  samples: Point[] = []
  seen = 0

  constructor(public snake: RSnake, showName: boolean) {
    const tx = getTextures()
    this.displayMass = snake.mass
    this.glowLayer.blendMode = 'add'
    this.aura = new Sprite(tx.glow)
    this.aura.anchor.set(0.5)
    this.aura.blendMode = 'add'
    this.glowLayer.addChild(this.aura)
    this.headGlow = new Sprite(tx.glow)
    this.headGlow.anchor.set(0.5)
    this.headGlow.blendMode = 'add'
    this.head = new Sprite(tx.head)
    this.head.anchor.set(0.5)
    for (let i = 0; i < 2; i++) {
      const horn = new Sprite(tx.spike)
      horn.anchor.set(0.1, 0.5)
      horn.visible = false
      this.horns.push(horn)
      this.headLayer.addChild(horn)
    }
    this.headLayer.addChild(this.headGlow, this.head)
    for (let i = 0; i < 2; i++) {
      const e = new Sprite(tx.eye)
      e.anchor.set(0.5)
      const p = new Sprite(tx.eye)
      p.anchor.set(0.5)
      this.eyes.push(e)
      this.pupils.push(p)
      this.headLayer.addChild(e, p)
    }
    this.label = new Text({
      text: snake.name,
      style: {
        fontFamily: 'Chakra Petch, sans-serif',
        fontSize: 15,
        fontWeight: '600',
        fill: 0xffffff,
        stroke: { color: 0x05060f, width: 4 },
      },
    })
    this.label.anchor.set(0.5, 1)
    this.label.alpha = 0.85
    this.label.visible = showName
    this.root.addChild(this.glowLayer, this.bodyLayer, this.detailLayer, this.headLayer, this.label)
  }

  private ensure(arr: Sprite[], n: number, layer: Container, tex: keyof ReturnType<typeof getTextures>, add = false) {
    const tx = getTextures()
    while (arr.length < n) {
      const s = new Sprite(tx[tex])
      s.anchor.set(0.5)
      if (add) s.blendMode = 'add'
      arr.push(s)
      layer.addChildAt(s, 0)
    }
  }

  /** Sample the trail at even spacing starting from the interpolated head. */
  private sample(hx: number, hy: number, length: number, spacing: number): void {
    const t = this.snake.trail
    const out = this.samples
    // Reuse point objects across frames instead of allocating a new object for every
    // body segment at refresh rate (especially expensive for long serpents).
    let count = 0
    const write = (x: number, y: number): void => {
      const p = out[count]
      if (p) {
        p.x = x
        p.y = y
      } else {
        out.push({ x, y })
      }
      count++
    }
    write(hx, hy)
    let px = hx, py = hy
    let need = spacing
    let travelled = 0
    for (let i = 1; i < t.length && count < MAX_SAMPLES; i++) {
      const qx = t[i].x, qy = t[i].y
      let seg = Math.hypot(qx - px, qy - py)
      while (seg >= need && count < MAX_SAMPLES) {
        const f = need / seg
        px = px + (qx - px) * f
        py = py + (qy - py) * f
        seg -= need
        travelled += need
        need = spacing
        write(px, py)
        if (travelled >= length) {
          out.length = count
          return
        }
      }
      need -= seg
      travelled += seg
      px = qx
      py = qy
    }
    out.length = count
  }

  update(alpha: number, time: number, quality: number, lookAngle: number | null, highlight: boolean): void {
    const s = this.snake
    const tx = getTextures()
    this.displayMass += (s.mass - this.displayMass) * 0.15
    const r = radiusFor(this.displayMass)
    const L = lengthFor(this.displayMass)
    const head = s.trail[0]
    const hx = s.prevX + (head.x - s.prevX) * alpha
    const hy = s.prevY + (head.y - s.prevY) * alpha
    const spacing = Math.max(3.2, r * 0.42)
    this.sample(hx, hy, L, spacing)
    const n = this.samples.length

    const skin = SKINS[s.skin] ?? SKINS[0]
    const stage = s.stage
    const apex = s.apex
    const tailFrom = 1 - CONFIG.apex.tailFrac
    const shimmer = stage >= 5 && !apex
    const band = Math.max(2, Math.round(9 / Math.max(1, spacing / 6)))
    const blink = s.shieldTicks > 0 ? 0.45 + 0.25 * Math.sin(time * 18) : 1
    const mutating = s.mutTicks > 0 ? s.mutActive : -1
    const phased = (s.cls === PHANTOM && s.abilityTicks > 0) || mutating === 0
    this.root.alpha = phased ? 0.3 + 0.1 * Math.sin(time * 9) : blink

    // --- body scales: sprite i draws sample i; new (tail) sprites are inserted at the bottom ---
    this.ensure(this.bodies, n, this.bodyLayer, 'scale')
    const glowEvery = quality >= 2 ? 2 : quality >= 1 ? 4 : 0
    const nGlow = glowEvery ? Math.ceil(n / glowEvery) : 0
    this.ensure(this.glows, nGlow, this.glowLayer, 'glow', true)

    const boostPulse = s.boosting ? 0.5 + 0.5 * Math.sin(time * 22) : 0
    for (let i = 0; i < this.bodies.length; i++) {
      const sp = this.bodies[i]
      const si = i
      if (i >= n) {
        sp.visible = false
        continue
      }
      const p = this.samples[si]
      const u = si / Math.max(1, n - 1) // 0 head .. 1 tail
      const taper = u < 0.6 ? 1 : 1 - (u - 0.6) * 1.35
      const rr = r * taper
      sp.visible = true
      sp.x = p.x
      sp.y = p.y
      sp.scale.set((rr * 2.15) / 128)
      let col = skin.colors[Math.floor(si / band) % skin.colors.length]
      if (shimmer) col = lerpColor(col, hsl(((si * 0.012 + time * 0.15) % 1 + 1) % 1, 0.85, 0.65), 0.35)
      if (apex) col = u >= tailFrom ? lerpColor(0xffc94a, 0xff7a2c, 0.5 + 0.5 * Math.sin(time * 8 - si * 0.4)) : lerpColor(col, 0x2a0b1e, 0.55)
      const wave = 0.86 + 0.14 * Math.sin(si * 0.55 - time * (s.boosting ? 16 : 5))
      sp.tint = shade(col, wave + boostPulse * 0.25)
    }

    for (let g = 0; g < this.glows.length; g++) {
      const sp = this.glows[g]
      const si = g * glowEvery
      if (g >= nGlow || si >= n) {
        sp.visible = false
        continue
      }
      const p = this.samples[si]
      const u = si / Math.max(1, n - 1)
      sp.visible = true
      sp.x = p.x
      sp.y = p.y
      const gs = (r * (2.6 + stage * 0.35 + boostPulse * 0.8) * (1 - u * 0.5)) / 64
      sp.scale.set(gs)
      sp.tint = apex ? (u >= tailFrom ? 0xffc94a : 0xff3b5c) : skin.glow
      sp.alpha = (0.16 + stage * 0.035 + (s.boosting ? 0.18 : 0)) * (highlight ? 1.6 : 1) * (apex ? 1.5 : 1)
    }

    // --- stage anatomy: stripes (2+), armour rings (4+), spines (3+) ---
    const want: { tex: 'dot' | 'ring' | 'spike'; si: number }[] = []
    if (stage >= 2) for (let si = 2; si < n - 2; si += 3) want.push({ tex: 'dot', si })
    if (stage >= 3) for (let si = 4; si < n * 0.85; si += stage >= 4 ? 4 : 6) want.push({ tex: 'spike', si })
    if (stage >= 4) for (let si = 3; si < n * 0.8; si += 5) want.push({ tex: 'ring', si })
    while (this.details.length < want.length) {
      const d = new Sprite(tx.dot)
      d.anchor.set(0.5)
      this.details.push(d)
      this.detailLayer.addChild(d)
    }
    for (let k = 0; k < this.details.length; k++) {
      const d = this.details[k]
      const w = want[k]
      if (!w) {
        d.visible = false
        continue
      }
      const p = this.samples[w.si]
      const q = this.samples[Math.max(0, w.si - 1)]
      const dir = Math.atan2(q.y - p.y, q.x - p.x)
      const u = w.si / Math.max(1, n - 1)
      const taper = u < 0.6 ? 1 : 1 - (u - 0.6) * 1.35
      const col = skin.colors[Math.floor(w.si / band) % skin.colors.length]
      d.visible = true
      d.texture = tx[w.tex]
      d.x = p.x
      d.y = p.y
      if (w.tex === 'dot') {
        d.rotation = dir
        d.scale.set((r * 0.55 * taper) / 16)
        d.tint = shade(col, 0.45)
        d.alpha = 0.75
        d.anchor.set(0.5)
      } else if (w.tex === 'spike') {
        d.rotation = dir + Math.PI
        d.anchor.set(0.05, 0.5)
        d.scale.set((r * 1.15 * taper) / 64, (r * 0.75 * taper) / 64)
        d.tint = shade(skin.glow, 1.25)
        d.alpha = 0.9
      } else {
        d.rotation = dir
        d.anchor.set(0.5)
        d.scale.set((r * 1.9 * taper) / 128)
        d.tint = shade(col, 1.35)
        d.alpha = 0.55 + 0.25 * Math.sin(time * 3 + w.si)
      }
    }

    // --- head ---
    const p0 = this.samples[0]
    const p1 = this.samples[Math.min(1, n - 1)]
    const dirA = n > 1 ? Math.atan2(p0.y - p1.y, p0.x - p1.x) : s.angle
    const hr = r * (1.12 + stage * 0.03)
    this.head.x = p0.x
    this.head.y = p0.y
    this.head.rotation = dirA
    this.head.scale.set((hr * 2.2) / 128)
    this.head.tint = shade(skin.colors[0], 1.05)
    this.headGlow.x = p0.x
    this.headGlow.y = p0.y
    this.headGlow.tint = skin.glow
    this.headGlow.scale.set((hr * (3.4 + boostPulse)) / 64)
    this.headGlow.alpha = quality > 0 ? 0.35 + (highlight ? 0.3 : 0) : 0

    const look = lookAngle ?? dirA
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? -1 : 1
      const ea = dirA + side * 0.62
      const ex = p0.x + Math.cos(ea) * hr * 0.55
      const ey = p0.y + Math.sin(ea) * hr * 0.55
      const er = hr * (0.36 - stage * 0.012)
      const e = this.eyes[k]
      e.x = ex
      e.y = ey
      e.scale.set((er * 2) / 64)
      e.tint = 0xffffff
      const pu = this.pupils[k]
      pu.x = ex + Math.cos(look) * er * 0.38
      pu.y = ey + Math.sin(look) * er * 0.38
      pu.scale.set((er * 1.15) / 64, (er * (stage >= 3 ? 1.3 : 1.15)) / 64)
      pu.rotation = look
      pu.tint = skin.eye
    }

    // --- leviathan crown ---
    for (let k = 0; k < 2; k++) {
      const h = this.horns[k]
      h.visible = stage >= 4
      if (!h.visible) continue
      const side = k === 0 ? -1 : 1
      const ba = dirA + side * 2.2
      h.x = p0.x + Math.cos(ba) * hr * 0.7
      h.y = p0.y + Math.sin(ba) * hr * 0.7
      h.rotation = dirA + Math.PI + side * -0.45
      const big = stage >= 5 ? 1.5 : 1
      h.scale.set((hr * 1.3 * big) / 64, (hr * 0.55 * big) / 64)
      h.tint = stage >= 5 ? 0xfff2b0 : shade(skin.glow, 1.3)
    }

    const powered = s.abilityTicks > 0 && !phased
    this.aura.visible = (stage >= 5 && quality > 0) || powered || mutating === 1
    if (mutating === 1) {
      // Reinforced Scales: a hard golden glint
      this.aura.x = p0.x
      this.aura.y = p0.y
      this.aura.tint = 0xffe08a
      this.aura.scale.set((hr * 5 * (1 + 0.08 * Math.sin(time * 20))) / 64)
      this.aura.alpha = 0.55
    } else if (powered) {
      this.aura.x = p0.x
      this.aura.y = p0.y
      this.aura.tint = CLASS_COLORS[s.cls] ?? 0xffffff
      this.aura.scale.set((hr * (s.cls === 4 ? 12 : 6) * (1 + 0.12 * Math.sin(time * 14))) / 64)
      this.aura.alpha = 0.45
    } else if (this.aura.visible) {
      this.aura.x = p0.x
      this.aura.y = p0.y
      this.aura.tint = hsl((time * 0.08) % 1, 0.9, 0.6)
      this.aura.scale.set((hr * (7 + Math.sin(time * 3) * 1.2)) / 64)
      this.aura.alpha = 0.22
    }

    this.label.x = p0.x
    this.label.y = p0.y - hr - 10
  }

  bounds(): { x0: number; y0: number; x1: number; y1: number } {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    const t = this.snake.trail
    for (let i = 0; i < t.length; i += 3) {
      const p = t[i]
      if (p.x < x0) x0 = p.x
      if (p.x > x1) x1 = p.x
      if (p.y < y0) y0 = p.y
      if (p.y > y1) y1 = p.y
    }
    const r = radiusFor(this.snake.mass) * 3
    return { x0: x0 - r, y0: y0 - r, x1: x1 + r, y1: y1 + r }
  }

  destroy(): void {
    this.root.destroy({ children: true })
  }
}
