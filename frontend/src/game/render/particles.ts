import { Container, Sprite, Texture } from 'pixi.js'
import { getTextures } from './textures'

interface P {
  s: Sprite
  vx: number
  vy: number
  life: number
  max: number
  size: number
  grow: number
  drag: number
  /** optional homing target */
  tx?: () => { x: number; y: number } | null
}

/** Pooled additive particle system for sparks, shockwaves and absorbed food. */
export class Particles {
  readonly layer = new Container()
  private live: P[] = []
  private pool: Sprite[] = []
  budget = 1800

  constructor() {
    this.layer.blendMode = 'add'
  }

  private sprite(tex: Texture): Sprite {
    const s = this.pool.pop() ?? new Sprite(tex)
    s.texture = tex
    s.anchor.set(0.5)
    s.visible = true
    s.alpha = 1
    s.rotation = 0
    this.layer.addChild(s)
    return s
  }

  emit(x: number, y: number, o: {
    vx?: number; vy?: number; life: number; size: number; color: number; grow?: number; drag?: number
    tex?: 'spark' | 'ring' | 'glow'; target?: () => { x: number; y: number } | null
  }): void {
    if (this.live.length >= this.budget) return
    const tx = getTextures()
    const s = this.sprite(tx[o.tex ?? 'spark'])
    s.x = x
    s.y = y
    s.tint = o.color
    this.live.push({ s, vx: o.vx ?? 0, vy: o.vy ?? 0, life: o.life, max: o.life, size: o.size, grow: o.grow ?? 0, drag: o.drag ?? 0.94, tx: o.target })
  }

  burst(x: number, y: number, n: number, colors: number[], speed: number, size: number, life = 0.9): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2
      const v = speed * (0.25 + Math.random())
      this.emit(x, y, {
        vx: Math.cos(a) * v, vy: Math.sin(a) * v,
        life: life * (0.5 + Math.random() * 0.7),
        size: size * (0.5 + Math.random()),
        color: colors[i % colors.length],
        drag: 0.93,
      })
    }
  }

  shockwave(x: number, y: number, color: number, size: number): void {
    this.emit(x, y, { life: 0.6, size, grow: size * 5, color, tex: 'ring', drag: 1 })
    this.emit(x, y, { life: 0.35, size: size * 2.5, grow: size * 3, color: 0xffffff, tex: 'glow', drag: 1 })
  }

  update(dt: number): void {
    const keep: P[] = []
    for (const p of this.live) {
      p.life -= dt
      if (p.life <= 0) {
        p.s.visible = false
        this.layer.removeChild(p.s)
        this.pool.push(p.s)
        continue
      }
      if (p.tx) {
        const t = p.tx()
        if (t) {
          const k = Math.min(1, dt * 14)
          p.s.x += (t.x - p.s.x) * k
          p.s.y += (t.y - p.s.y) * k
        }
      } else {
        p.s.x += p.vx * dt
        p.s.y += p.vy * dt
        const d = Math.pow(p.drag, dt * 60)
        p.vx *= d
        p.vy *= d
      }
      const u = p.life / p.max
      p.size += p.grow * dt
      const base = p.s.texture.width
      p.s.scale.set((p.size * (p.tx ? u : 1)) / base * 2)
      p.s.alpha = Math.min(1, u * 1.6)
      keep.push(p)
    }
    this.live = keep
  }

  get count(): number {
    return this.live.length
  }
}
