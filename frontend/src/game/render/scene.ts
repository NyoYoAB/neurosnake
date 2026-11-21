import { Application, Container, Graphics, Sprite, TilingSprite } from 'pixi.js'
import { CLASS_COLORS, CONFIG, ENERGY_BURST, MUTATIONS, STORM, STORMS, classOf, radiusFor } from '../sim/config'
import { Rng } from '../sim/rng'
import { TERRAIN } from '../sim/terrain'
import { SKINS } from '../sim/skins'
import { FOOD_CRYSTAL, FOOD_FRAGMENT, type Food, type GameEvent, type Storm, type ApexInfo } from '../sim/world'
import { BIOMES, biomeAt } from './biomes'
import { lerpColor, shade } from './color'
import { Particles } from './particles'
import { SnakeView, type RSnake } from './snakeView'
import { getTextures } from './textures'

export interface FoodSource {
  queryFood(x: number, y: number, r: number, fn: (f: Food) => void): void
}

export interface FrameState {
  snakes: RSnake[]
  food: FoodSource
  tick: number
  alpha: number
  focusId: number | null
  myId: number | null
  lookAngle: number | null
  /** ids of snakes to draw highlighted (e.g. Predator Instinct) */
  highlight?: Set<number>
  /** Predator Instinct strength 0..1 (0 = off) */
  instinct?: number
  storms?: Storm[]
  apex?: ApexInfo | null
}

export interface Settings {
  quality: number // 0 low, 1 medium, 2 high
  showNames: boolean
  minimap: boolean
}

const R = CONFIG.worldRadius

interface Decor {
  s: Sprite
  x: number
  y: number
  r: number
  phase: number
  kind: string
}

export class Scene {
  readonly app: Application
  private floor: TilingSprite
  private world = new Container()
  private nebula = new Container()
  private decorLayer = new Container()
  private foodLayer = new Container()
  private snakeLayer = new Container()
  readonly particles = new Particles()
  private hud = new Container()
  private motes: { s: Sprite; x: number; y: number; z: number }[] = []
  private minimap = new Graphics()
  private instinctWorld = new Graphics()
  private stormLayer = new Graphics()
  private terrainStatic = new Graphics()
  private terrainAnim = new Graphics()
  private bolts: { pts: number[]; life: number; col: number }[] = []
  private instinctHud = new Graphics()
  private moteLayer!: Container
  private boundary = new Graphics()
  private foodSprites: Sprite[] = []
  private decor: Decor[] = []
  private views = new Map<number, SnakeView>()
  /** Reused every frame to avoid allocating/sorting a fresh snake array. */
  private renderOrder: RSnake[] = []
  private presentIds = new Set<number>()
  cam = { x: 0, y: 0, zoom: 1, shake: 0 }
  private time = 0
  private frame = 0
  settings: Settings = { quality: 2, showNames: true, minimap: true }
  /** world-space position for each snake head this frame (for homing particles) */
  headPos = new Map<number, { x: number; y: number }>()

  constructor(app: Application) {
    this.app = app
    const tx = getTextures()
    this.floor = new TilingSprite({ texture: tx.hex, width: app.screen.width, height: app.screen.height })
    this.nebula.blendMode = 'add'
    this.snakeLayer.sortableChildren = true
    this.foodLayer.blendMode = 'add'
    this.buildNebula()
    this.buildDecor()
    this.drawBoundary()
    this.world.addChild(this.nebula, this.decorLayer, this.boundary, this.terrainStatic, this.terrainAnim, this.stormLayer, this.foodLayer, this.snakeLayer, this.particles.layer, this.instinctWorld)
    const moteLayer = (this.moteLayer = new Container())
    moteLayer.blendMode = 'add'
    const rng = new Rng(99)
    for (let i = 0; i < 110; i++) {
      const s = new Sprite(tx.spark)
      s.anchor.set(0.5)
      moteLayer.addChild(s)
      this.motes.push({ s, x: rng.next(), y: rng.next(), z: 0.2 + rng.next() * 0.6 })
    }
    this.hud.addChild(this.instinctHud, this.minimap)
    this.buildTerrain()
    app.stage.addChild(this.floor, this.world, moteLayer, this.hud)
  }

  private buildNebula(): void {
    const tx = getTextures()
    const rng = new Rng(4242)
    for (let i = 0; i < 70; i++) {
      const a = rng.range(0, Math.PI * 2)
      const d = Math.sqrt(rng.next()) * R
      const x = Math.cos(a) * d, y = Math.sin(a) * d
      const b = biomeAt(x, y)
      const s = new Sprite(tx.glow)
      s.anchor.set(0.5)
      s.x = x
      s.y = y
      s.scale.set(rng.range(7, 16))
      s.tint = rng.next() < 0.7 ? b.color : b.accent
      s.alpha = rng.range(0.05, 0.11)
      this.nebula.addChild(s)
    }
  }

  private buildDecor(): void {
    const tx = getTextures()
    const rng = new Rng(777)
    for (let i = 0; i < 420; i++) {
      const a = rng.range(0, Math.PI * 2)
      const d = Math.sqrt(rng.next()) * (R - 60)
      const x = Math.cos(a) * d, y = Math.sin(a) * d
      const b = biomeAt(x, y)
      const kind = b.id
      const s = new Sprite(kind === 'crystal' ? tx.spike : kind === 'celestial' ? tx.ring : kind === 'jungle' ? tx.spike : tx.glow)
      s.anchor.set(kind === 'jungle' || kind === 'crystal' ? 0.05 : 0.5, 0.5)
      s.blendMode = 'add'
      s.x = x
      s.y = y
      const r = rng.range(18, 60)
      s.rotation = rng.range(0, Math.PI * 2)
      s.tint = rng.next() < 0.6 ? b.color : b.accent
      s.alpha = 0.18
      if (kind === 'crystal') s.scale.set(r / 40, r / 90)
      else if (kind === 'jungle') s.scale.set(r / 36, r / 110)
      else if (kind === 'celestial') s.scale.set(r / 50)
      else s.scale.set(r / 50)
      this.decorLayer.addChild(s)
      this.decor.push({ s, x, y, r, phase: rng.range(0, 6.28), kind })
      // clustered fronds / crystals
      if (kind === 'jungle' || kind === 'crystal') {
        for (let k = 0; k < 3; k++) {
          const c = new Sprite(s.texture)
          c.anchor.set(0.05, 0.5)
          c.blendMode = 'add'
          c.x = x
          c.y = y
          c.rotation = s.rotation + rng.range(-0.9, 0.9)
          c.tint = s.tint
          c.alpha = 0.14
          c.scale.set(s.scale.x * rng.range(0.6, 1), s.scale.y)
          this.decorLayer.addChild(c)
          this.decor.push({ s: c, x, y, r, phase: rng.range(0, 6.28), kind })
        }
      }
    }
  }

  private drawBoundary(): void {
    const g = this.boundary
    g.clear()
    g.circle(0, 0, R + 1600).stroke({ width: 3200, color: 0x020208, alpha: 0.78 })
    g.circle(0, 0, R + 10).stroke({ width: 60, color: 0xff2e7a, alpha: 0.08 })
    g.circle(0, 0, R + 4).stroke({ width: 22, color: 0xff2e7a, alpha: 0.22 })
    g.circle(0, 0, R).stroke({ width: 6, color: 0xff5c9a, alpha: 0.95 })
  }

  resize(): void {
    this.floor.width = this.app.screen.width
    this.floor.height = this.app.screen.height
  }

  onEvents(events: GameEvent[], byId: Map<number, RSnake>, myId: number | null): void {
    for (const e of events) {
      if (e.type === 'death') {
        const skin = SKINS[e.skin] ?? SKINS[0]
        const r = radiusFor(e.mass)
        const n = Math.min(160, 40 + e.mass / 4)
        this.particles.burst(e.x, e.y, n, [...skin.colors, 0xffffff], 260 + r * 6, 3 + r * 0.35, 1.1)
        this.particles.shockwave(e.x, e.y, skin.glow, r * 1.5)
        const sn = byId.get(e.id)
        if (sn && this.settings.quality > 0) {
          for (let i = 0; i < sn.trail.length; i += 6) {
            const p = sn.trail[i]
            this.particles.burst(p.x, p.y, 2, skin.colors, 90, 2 + r * 0.25, 0.8)
          }
        }
        const v = this.views.get(e.id)
        if (v) {
          v.destroy()
          this.views.delete(e.id)
        }
        if (e.killer === myId || e.id === myId) this.cam.shake = Math.min(26, 8 + r * 0.4)
      } else if (e.type === 'eat') {
        if (this.settings.quality > 0 && this.isVisible(e.x, e.y, 40)) {
          const id = e.id
          this.particles.emit(e.x, e.y, {
            life: 0.22, size: 4 + e.value * 1.5, color: e.color,
            target: () => this.headPos.get(id) ?? null,
          })
        }
      } else if (e.type === 'ability') {
        const p = this.headPos.get(e.id) ?? (() => {
          const sn = byId.get(e.id)
          return sn ? sn.trail[0] : null
        })()
        if (p && this.isVisible(p.x, p.y, 300)) {
          const col = CLASS_COLORS[e.cls] ?? 0xffffff
          this.particles.shockwave(p.x, p.y, col, e.cls === STORM ? classOf(STORM).surgeRadius! / 1.6 : 40)
          if (this.settings.quality > 0) this.particles.burst(p.x, p.y, 24, [col, 0xffffff], 220, 3, 0.6)
        }
      } else if (e.type === 'warp') {
        for (const [x, y, col] of [
          [e.x0, e.y0, 0xffd27a],
          [e.x1, e.y1, 0x9b6bff],
        ] as const) {
          if (!this.isVisible(x, y, 300)) continue
          this.particles.shockwave(x, y, col, 60)
          if (this.settings.quality > 0) this.particles.burst(x, y, 26, [col, 0xffffff], 240, 3, 0.6)
        }
      } else if (e.type === 'bite') {
        if (this.isVisible(e.x, e.y, 200)) {
          this.particles.burst(e.x, e.y, 16, [0xffc94a, 0xff3b5c, 0xffffff], 220, 3, 0.5)
          if (e.id === myId) this.cam.shake = Math.max(this.cam.shake, 5)
        }
      } else if (e.type === 'apex' && e.phase === 'slain') {
        if (this.isVisible(e.x, e.y, 600)) {
          this.particles.shockwave(e.x, e.y, 0xff3b5c, 420)
          this.particles.shockwave(e.x, e.y, 0xffc94a, 260)
          if (this.settings.quality > 0) this.particles.burst(e.x, e.y, 70, [0xff3b5c, 0xffc94a, 0xffffff], 520, 4, 1.1)
          this.cam.shake = Math.max(this.cam.shake, 22)
        }
      } else if (e.type === 'mutate') {
        if (this.isVisible(e.x, e.y, 400)) {
          const big = e.kind === ENERGY_BURST
          this.particles.shockwave(e.x, e.y, big ? 0xfff2a8 : 0xffffff, big ? MUTATIONS.kinds[ENERGY_BURST].radius / 1.6 : 50)
          if (this.settings.quality > 0) this.particles.burst(e.x, e.y, big ? 40 : 20, [0xfff2a8, 0xffffff, 0xc79bff], big ? 380 : 200, 3, 0.7)
          if (big) this.cam.shake = Math.max(this.cam.shake, 10)
        }
      } else if (e.type === 'mutation') {
        const p = this.headPos.get(e.id)
        if (p && this.isVisible(p.x, p.y, 200)) this.particles.burst(p.x, p.y, 14, [0xfff2a8, 0xffffff], 140, 2.5, 0.6)
      } else if (e.type === 'upgrade') {
        const p = this.headPos.get(e.id)
        if (p && this.isVisible(p.x, p.y, 200)) this.particles.burst(p.x, p.y, 18, [0xffd76a, 0xffffff], 160, 2.5, 0.7)
      } else if (e.type === 'evolve') {
        const p = this.headPos.get(e.id)
        const sn = byId.get(e.id)
        if (p && sn) {
          const skin = SKINS[sn.skin] ?? SKINS[0]
          this.particles.shockwave(p.x, p.y, skin.glow, radiusFor(sn.mass) * 2)
          this.particles.burst(p.x, p.y, 50, [skin.glow, 0xffffff, ...skin.colors], 320, 4, 1.2)
        }
      }
    }
  }

  isVisible(x: number, y: number, pad: number): boolean {
    const w = this.app.screen.width / 2 / this.cam.zoom + pad
    const h = this.app.screen.height / 2 / this.cam.zoom + pad
    return Math.abs(x - this.cam.x) < w && Math.abs(y - this.cam.y) < h
  }

  render(st: FrameState, dt: number): void {
    this.time += dt
    this.frame++
    const t = this.time
    const sw = this.app.screen.width, sh = this.app.screen.height

    // ---- camera ----
    const focus = st.focusId != null ? st.snakes.find((s) => s.id === st.focusId && s.alive) : undefined
    let targetZoom = Math.min(sw, sh) / 900
    if (focus) {
      const h = focus.trail[0]
      const fx = focus.prevX + (h.x - focus.prevX) * st.alpha
      const fy = focus.prevY + (h.y - focus.prevY) * st.alpha
      const k = Math.min(1, dt * 9)
      this.cam.x += (fx - this.cam.x) * k
      this.cam.y += (fy - this.cam.y) * k
      const r = radiusFor(focus.mass)
      targetZoom *= Math.max(0.42, 1.18 - (r - 11) * 0.018) * (focus.boosting ? 0.95 : 1)
    } else {
      // attract mode: slow orbit around the arena
      this.cam.x += (Math.cos(t * 0.05) * R * 0.45 - this.cam.x) * Math.min(1, dt * 0.6)
      this.cam.y += (Math.sin(t * 0.05) * R * 0.45 - this.cam.y) * Math.min(1, dt * 0.6)
      targetZoom *= 0.75
    }
    this.cam.zoom += (targetZoom - this.cam.zoom) * Math.min(1, dt * 2.5)
    const z = this.cam.zoom
    let sx = 0, sy = 0
    if (this.cam.shake > 0.1) {
      sx = (Math.random() - 0.5) * this.cam.shake
      sy = (Math.random() - 0.5) * this.cam.shake
      this.cam.shake *= Math.pow(0.02, dt)
    }
    this.world.scale.set(z)
    this.world.position.set(sw / 2 - this.cam.x * z + sx, sh / 2 - this.cam.y * z + sy)
    this.floor.tileScale.set(z)
    this.floor.tilePosition.set(sw / 2 - this.cam.x * z + sx, sh / 2 - this.cam.y * z + sy)
    const biome = biomeAt(this.cam.x, this.cam.y)
    this.app.renderer.background.color = lerpColor(this.app.renderer.background.color.toNumber(), biome.floor, Math.min(1, dt * 1.5))
    this.floor.tint = lerpColor(this.floor.tint as number, shade(biome.color, 1.6), Math.min(1, dt * 1.5))

    const viewR = Math.hypot(sw, sh) / 2 / z + 40
    // low quality skips the big full-screen additive layers (fill-rate bound on weak GPUs)
    const lite = this.settings.quality === 0
    this.nebula.visible = !lite
    this.moteLayer.visible = !lite

    // ---- decor ----
    for (const d of this.decor) {
      const vis = Math.abs(d.x - this.cam.x) < viewR + d.r && Math.abs(d.y - this.cam.y) < viewR + d.r
      d.s.visible = vis
      if (!vis) continue
      if (d.kind === 'volcanic') d.s.alpha = 0.12 + 0.1 * Math.sin(t * 2 + d.phase)
      else if (d.kind === 'abyss') {
        d.s.alpha = 0.1 + 0.1 * Math.sin(t * 1.3 + d.phase)
        d.s.y = d.y + Math.sin(t * 0.6 + d.phase) * 14
      } else if (d.kind === 'celestial') d.s.rotation += dt * 0.15
      else if (d.kind === 'jungle') d.s.rotation += Math.sin(t * 1.4 + d.phase) * dt * 0.08
    }

    // ---- food ----
    let fi = 0
    const tx = getTextures()
    st.food.queryFood(this.cam.x, this.cam.y, viewR, (f) => {
      let sp = this.foodSprites[fi]
      if (!sp) {
        sp = new Sprite(tx.food)
        sp.anchor.set(0.5)
        this.foodSprites.push(sp)
        this.foodLayer.addChild(sp)
      }
      fi++
      sp.visible = true
      const age = Math.min(1, (st.tick - f.born + st.alpha) / 8)
      const pulse = 1 + 0.18 * Math.sin(t * 4 + f.id * 1.7)
      sp.x = f.x + Math.sin(t * 1.5 + f.id) * 1.5
      sp.y = f.y + Math.cos(t * 1.3 + f.id) * 1.5
      if (f.kind === FOOD_FRAGMENT) {
        // rare mutation fragment: big, bright, throbbing
        const throb = 1 + 0.35 * Math.sin(t * 7 + f.id)
        sp.scale.set(((f.r * 5.5) / 64) * throb * age)
        sp.tint = (Math.floor(t * 6 + f.id) & 1) === 0 ? f.color : 0xffffff
      } else if (f.kind === FOOD_CRYSTAL) {
        sp.scale.set(((f.r * 4.6) / 64) * (1 + 0.25 * Math.sin(t * 9 + f.id * 2.3)) * age)
        sp.tint = f.color
      } else {
        sp.scale.set(((f.r * 4.2) / 64) * pulse * age)
        sp.tint = f.color
      }
    })
    this.drawTerrain()
    this.drawStorms(st.storms ?? [], dt)
    for (let i = fi; i < this.foodSprites.length; i++) this.foodSprites[i].visible = false

    // ---- snakes ----
    const present = this.presentIds
    present.clear()
    this.headPos.clear()
    // Reuse the ordering buffer; preserve the existing mass-based draw order.
    const order = this.renderOrder
    order.length = 0
    for (const s of st.snakes) if (s.alive) order.push(s)
    order.sort((a, b) => b.mass - a.mass)
    for (const s of order) {
      present.add(s.id)
      let v = this.views.get(s.id)
      if (v && v.snake !== s && (v.snake.skin !== s.skin || v.snake.name !== s.name)) {
        // same id, different serpent (switching between offline and online worlds)
        v.destroy()
        this.views.delete(s.id)
        v = undefined
      }
      const h = s.trail[0]
      this.headPos.set(s.id, { x: s.prevX + (h.x - s.prevX) * st.alpha, y: s.prevY + (h.y - s.prevY) * st.alpha })
      if (!v) {
        v = new SnakeView(s, this.settings.showNames)
        this.views.set(s.id, v)
      }
      v.snake = s
      const b = v.bounds()
      const vis = b.x1 > this.cam.x - viewR && b.x0 < this.cam.x + viewR && b.y1 > this.cam.y - viewR && b.y0 < this.cam.y + viewR
      v.root.visible = vis
      if (vis) {
        if (v.root.parent !== this.snakeLayer) this.snakeLayer.addChild(v.root)
        v.root.zIndex = -s.mass
        v.update(st.alpha, t, this.settings.quality, s.id === st.myId ? st.lookAngle : null, st.highlight?.has(s.id) ?? false)
      }
    }
    for (const [id, v] of this.views) {
      if (!present.has(id)) {
        v.destroy()
        this.views.delete(id)
      }
    }
    // boost sparks
    if (this.settings.quality > 0) {
      for (const s of order) {
        if (!s.boosting || !this.views.get(s.id)?.root.visible) continue
        const tail = s.trail[s.trail.length - 1]
        const skin = SKINS[s.skin] ?? SKINS[0]
        if (Math.random() < 0.7) {
          this.particles.emit(tail.x, tail.y, {
            vx: (Math.random() - 0.5) * 40, vy: (Math.random() - 0.5) * 40,
            life: 0.5, size: 3 + radiusFor(s.mass) * 0.25, color: skin.glow,
          })
        }
        if (s.stage >= 3 && Math.random() < 0.5) {
          const p = s.trail[Math.floor(Math.random() * s.trail.length)]
          this.particles.emit(p.x, p.y, { life: 0.6, size: 2.5, color: 0xffffff, vx: 0, vy: 0 })
        }
      }
    }

    this.particles.update(dt)

    // ---- ambient motes (parallax, biome-tinted) ----
    for (const m of lite ? [] : this.motes) {
      const px = (((m.x * sw - this.cam.x * z * m.z) % sw) + sw) % sw
      const py = (((m.y * sh - this.cam.y * z * m.z + Math.sin(t * 0.3 + m.x * 10) * 20) % sh) + sh) % sh
      m.s.x = px
      m.s.y = py
      m.s.scale.set(m.z * 0.45)
      m.s.tint = m.x > 0.5 ? biome.accent : biome.color
      m.s.alpha = 0.25 + 0.25 * Math.sin(t * 1.5 + m.y * 30)
    }

    this.drawInstinct(st, sw, sh)

    // ---- minimap ----
    this.minimap.visible = this.settings.minimap && st.myId != null
    if (this.minimap.visible && this.frame % 4 === 0) this.drawMinimap(st, sw, sh)
  }

  /**
   * Predator Instinct: rings around nearby serpents (red: threat, green: prey), arrows at the
   * screen edge for those out of view, and gold markers on rich remains. Uses only what the
   * client already knows, so it reveals nothing the server did not send.
   */
  private drawInstinct(st: FrameState, sw: number, sh: number): void {
    const gw = this.instinctWorld, gh = this.instinctHud
    gw.clear()
    gh.clear()
    const k = st.instinct ?? 0
    const me = k > 0 ? st.snakes.find((s) => s.id === st.myId && s.alive) : undefined
    if (!me) return
    const I = CONFIG.instinct
    const mp = this.headPos.get(me.id) ?? me.trail[0]
    const z = this.cam.zoom
    const pulse = 0.75 + 0.25 * Math.sin(this.time * 8)
    gh.rect(0, 0, sw, sh).fill({ color: 0x2a0a3a, alpha: 0.16 * k })
    for (const o of st.snakes) {
      if (!o.alive || o.id === me.id) continue
      const p = this.headPos.get(o.id) ?? o.trail[0]
      const dx = p.x - mp.x, dy = p.y - mp.y
      const d = Math.hypot(dx, dy)
      if (d > I.range) continue
      const threat = o.mass > me.mass * I.threat
      const prey = o.mass < me.mass * I.prey
      if (!threat && !prey) continue
      const col = threat ? 0xff3b5c : 0x5cff9a
      const near = 1 - d / I.range
      const sx = sw / 2 + (p.x - this.cam.x) * z
      const sy = sh / 2 + (p.y - this.cam.y) * z
      const m = 26
      if (sx > m && sx < sw - m && sy > m && sy < sh - m) {
        const r = radiusFor(o.mass) * 2.4 + 10
        gw.circle(p.x, p.y, r * (threat ? 1 + 0.15 * pulse : 1)).stroke({ width: 3 / z, color: col, alpha: k * (0.5 + 0.5 * near) })
        if (threat) gw.circle(p.x, p.y, r * 1.6).stroke({ width: 1.5 / z, color: col, alpha: k * 0.3 * pulse })
      } else {
        // edge arrow pointing at the off-screen serpent
        const a = Math.atan2(sy - sh / 2, sx - sw / 2)
        const ex = Math.cos(a), ey = Math.sin(a)
        const t = Math.min((sw / 2 - m) / Math.abs(ex || 1e-6), (sh / 2 - m) / Math.abs(ey || 1e-6))
        const ax = sw / 2 + ex * t, ay = sh / 2 + ey * t
        const size = 9 + Math.min(10, radiusFor(o.mass) / 3)
        gh.moveTo(ax + ex * size, ay + ey * size)
          .lineTo(ax - ex * size * 0.6 - ey * size * 0.7, ay - ey * size * 0.6 + ex * size * 0.7)
          .lineTo(ax - ex * size * 0.6 + ey * size * 0.7, ay - ey * size * 0.6 - ex * size * 0.7)
          .closePath()
          .fill({ color: col, alpha: k * (0.45 + 0.55 * near) })
      }
    }
    // opportunities: rich remains nearby
    const view = Math.max(sw, sh) / 2 / z
    st.food.queryFood(mp.x, mp.y, Math.min(view, I.range), (f) => {
      if (f.value < 4) return
      gw.circle(f.x, f.y, f.r + 7).stroke({ width: 2 / z, color: 0xffd76a, alpha: k * 0.55 * pulse })
    })
  }

  /** Static terrain art, drawn once: crystal pillars, thornbrakes, lava crust, whirlpool basins. */
  private buildTerrain(): void {
    const g = this.terrainStatic
    const rng = new Rng(7)
    for (const t of TERRAIN.thorns) {
      g.circle(t.x, t.y, t.r).fill({ color: 0x0d3b24, alpha: 0.55 })
      const n = Math.round(t.r / 9)
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rng.range(-0.1, 0.1)
        const r0 = t.r * rng.range(0.75, 0.95), r1 = t.r + rng.range(6, 18)
        g.moveTo(t.x + Math.cos(a - 0.08) * r0, t.y + Math.sin(a - 0.08) * r0)
          .lineTo(t.x + Math.cos(a) * r1, t.y + Math.sin(a) * r1)
          .lineTo(t.x + Math.cos(a + 0.08) * r0, t.y + Math.sin(a + 0.08) * r0)
          .closePath()
          .fill({ color: 0x2bd98a, alpha: 0.6 })
      }
      for (let i = 0; i < n / 2; i++) {
        const a = rng.range(0, Math.PI * 2), d = rng.range(0, t.r * 0.7)
        g.circle(t.x + Math.cos(a) * d, t.y + Math.sin(a) * d, rng.range(2, 5)).fill({ color: 0xb6ff5c, alpha: 0.35 })
      }
    }
    for (const l of TERRAIN.lava) {
      g.circle(l.x, l.y, l.r + 14).fill({ color: 0x2a0a05, alpha: 0.9 })
      g.circle(l.x, l.y, l.r).fill({ color: 0x8a1e06, alpha: 0.95 })
    }
    for (const w of TERRAIN.whirlpools) {
      g.circle(w.x, w.y, w.r).fill({ color: 0x06204f, alpha: 0.5 })
      g.circle(w.x, w.y, w.r).stroke({ width: 3, color: 0x1ff0d0, alpha: 0.25 })
    }
    for (const p of TERRAIN.pillars) {
      g.circle(p.x, p.y, p.r * 1.5).fill({ color: 0x5ce1ff, alpha: 0.07 })
      const n = 6 + rng.int(0, 2)
      const pts: number[] = []
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rng.range(-0.2, 0.2)
        const r = p.r * rng.range(0.85, 1.12)
        pts.push(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r)
      }
      g.poly(pts).fill({ color: 0x1d5f8a, alpha: 0.95 }).stroke({ width: 3, color: 0x9ff0ff, alpha: 0.85 })
      const inner = pts.map((v, i) => (i % 2 === 0 ? p.x + (v - p.x) * 0.55 : p.y + (v - p.y) * 0.55))
      g.poly(inner).fill({ color: 0x8fe8ff, alpha: 0.45 })
      g.moveTo(pts[0], pts[1]).lineTo(p.x, p.y).lineTo(pts[4], pts[5]).stroke({ width: 1.5, color: 0xd29bff, alpha: 0.6 })
    }
  }

  /** Animated terrain (only what is on screen): molten lava, swirling water, spinning gates. */
  private drawTerrain(): void {
    const g = this.terrainAnim
    g.clear()
    const t = this.time
    const z = this.cam.zoom
    for (const l of TERRAIN.lava) {
      if (!this.isVisible(l.x, l.y, l.r)) continue
      g.circle(l.x, l.y, l.r * (0.72 + 0.05 * Math.sin(t * 1.7 + l.x))).fill({ color: 0xff5a2c, alpha: 0.75 })
      g.circle(l.x, l.y, l.r * (0.4 + 0.06 * Math.sin(t * 2.3 + l.y))).fill({ color: 0xffc23c, alpha: 0.7 })
      for (let i = 0; i < 4; i++) {
        const a = t * 0.4 + i * 1.7 + l.x
        const d = l.r * (0.3 + 0.35 * ((Math.sin(t * 0.9 + i * 2.1) + 1) / 2))
        g.circle(l.x + Math.cos(a) * d, l.y + Math.sin(a) * d, 4 + 3 * Math.sin(t * 3 + i)).fill({ color: 0xfff0a0, alpha: 0.6 })
      }
    }
    for (const w of TERRAIN.whirlpools) {
      if (!this.isVisible(w.x, w.y, w.r)) continue
      for (let arm = 0; arm < 3; arm++) {
        const a0 = t * 1.2 + (arm * Math.PI * 2) / 3
        g.moveTo(w.x + Math.cos(a0) * w.r * 0.15, w.y + Math.sin(a0) * w.r * 0.15)
        for (let k = 1; k <= 12; k++) {
          const f = k / 12
          const a = a0 + f * 2.6
          g.lineTo(w.x + Math.cos(a) * w.r * (0.15 + f * 0.8), w.y + Math.sin(a) * w.r * (0.15 + f * 0.8))
        }
        g.stroke({ width: 4 / Math.max(z, 0.5), color: 0x1ff0d0, alpha: 0.35 })
      }
    }
    TERRAIN.portals.forEach((p, i) => {
      if (!this.isVisible(p.x, p.y, p.r * 2)) return
      const col = i % 2 === 0 ? 0xffd27a : 0x9b6bff
      g.circle(p.x, p.y, p.r * 1.25).fill({ color: col, alpha: 0.12 })
      g.circle(p.x, p.y, p.r * 0.8).fill({ color: 0x05060f, alpha: 0.85 })
      for (let k = 0; k < 3; k++) {
        const a = t * (1.5 + k * 0.6) * (k % 2 ? -1 : 1) + k
        const rr = p.r * (0.85 + k * 0.14)
        g.moveTo(p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr)
          .arc(p.x, p.y, rr, a, a + 2.2)
          .stroke({ width: 4, color: col, alpha: 0.8 - k * 0.2 })
      }
      g.circle(p.x, p.y, p.r * 0.35 * (1 + 0.15 * Math.sin(t * 5))).fill({ color: 0xffffff, alpha: 0.5 })
    })
  }

  /** Energy storms: a churning violet field with rotating rings and lightning. */
  private drawStorms(storms: Storm[], dt: number): void {
    const g = this.stormLayer
    g.clear()
    const T = CONFIG.tickRate
    const t = this.time
    const z = this.cam.zoom
    for (const b of this.bolts) b.life -= dt
    this.bolts = this.bolts.filter((b) => b.life > 0)
    for (const st of storms) {
      if (!this.isVisible(st.x, st.y, st.r + 40)) continue
      const warm = STORMS.warmup * T
      const k = st.age < warm ? st.age / warm : Math.max(0, Math.min(1, (st.life - st.age) / (STORMS.fade * T)))
      const live = st.age >= warm && st.age <= st.life - STORMS.fade * T
      g.circle(st.x, st.y, st.r).fill({ color: 0x2b0f55, alpha: 0.22 * k })
      g.circle(st.x, st.y, st.r * 0.62).fill({ color: 0x5a1fa0, alpha: 0.1 * k })
      g.circle(st.x, st.y, st.r).stroke({ width: (live ? 5 : 2) / z, color: live ? 0x8ff7ff : 0xc79bff, alpha: (live ? 0.75 : 0.45 + 0.3 * Math.sin(t * 10)) * k })
      for (let i = 0; i < 3; i++) {
        const rr = st.r * (0.35 + i * 0.22)
        const a0 = t * (0.6 + i * 0.35) * (i % 2 ? -1 : 1) + i * 2
        g.arc(st.x, st.y, rr, a0, a0 + 1.6).stroke({ width: 3 / z, color: 0xc79bff, alpha: 0.35 * k })
        g.moveTo(st.x + Math.cos(a0 + Math.PI) * rr, st.y + Math.sin(a0 + Math.PI) * rr)
        g.arc(st.x, st.y, rr, a0 + Math.PI, a0 + Math.PI + 1.1).stroke({ width: 2 / z, color: 0x8ff7ff, alpha: 0.3 * k })
      }
      // lightning (cosmetic only, so Math.random is fine here)
      if (live && this.settings.quality > 0 && Math.random() < dt * 4) {
        const a = Math.random() * Math.PI * 2
        let x = st.x + Math.cos(a) * st.r * Math.random() * 0.8
        let y = st.y + Math.sin(a) * st.r * Math.random() * 0.8
        const pts = [x, y]
        const dir = Math.random() * Math.PI * 2
        for (let j = 0; j < 6; j++) {
          x += Math.cos(dir + (Math.random() - 0.5) * 1.6) * st.r * 0.08
          y += Math.sin(dir + (Math.random() - 0.5) * 1.6) * st.r * 0.08
          pts.push(x, y)
        }
        this.bolts.push({ pts, life: 0.18, col: Math.random() < 0.5 ? 0xffffff : 0x8ff7ff })
      }
    }
    for (const b of this.bolts) {
      g.moveTo(b.pts[0], b.pts[1])
      for (let j = 2; j < b.pts.length; j += 2) g.lineTo(b.pts[j], b.pts[j + 1])
      g.stroke({ width: 3 / z, color: b.col, alpha: Math.min(1, b.life / 0.1) })
    }
  }

  private drawMinimap(st: FrameState, sw: number, sh: number): void {
    const g = this.minimap
    const size = Math.min(150, Math.max(96, Math.min(sw, sh) * 0.2))
    const cx = sw - size / 2 - 18
    const cy = sh - size / 2 - 18
    const k = size / 2 / R
    g.clear()
    g.circle(cx, cy, size / 2 + 3).fill({ color: 0x05060f, alpha: 0.65 })
    // biome sectors
    for (let i = 0; i < 4; i++) {
      const a0 = -Math.PI / 4 + (i * Math.PI) / 2
      g.moveTo(cx, cy).arc(cx, cy, size / 2, a0, a0 + Math.PI / 2).closePath().fill({ color: BIOMES[1 + i].color, alpha: 0.13 })
    }
    g.circle(cx, cy, size / 2 * 0.28).fill({ color: BIOMES[0].color, alpha: 0.2 })
    g.circle(cx, cy, size / 2).stroke({ width: 1.5, color: 0xff5c9a, alpha: 0.7 })
    for (const p of TERRAIN.pillars) g.circle(cx + p.x * k, cy + p.y * k, 1.2).fill({ color: 0x9ff0ff, alpha: 0.8 })
    for (const l of TERRAIN.lava) g.circle(cx + l.x * k, cy + l.y * k, Math.max(1.5, l.r * k)).fill({ color: 0xff5a2c, alpha: 0.7 })
    for (const w of TERRAIN.whirlpools) g.circle(cx + w.x * k, cy + w.y * k, Math.max(1.5, w.r * k)).stroke({ width: 1, color: 0x1ff0d0, alpha: 0.7 })
    TERRAIN.portals.forEach((p, i) => g.circle(cx + p.x * k, cy + p.y * k, 2).fill({ color: i % 2 === 0 ? 0xffd27a : 0x9b6bff }))
    for (const s of st.storms ?? []) {
      g.circle(cx + s.x * k, cy + s.y * k, s.r * k).fill({ color: 0x7a3cff, alpha: 0.35 }).stroke({ width: 1, color: 0x8ff7ff, alpha: 0.8 })
    }
    const top = [...st.snakes].filter((s) => s.alive).sort((a, b) => b.mass - a.mass).slice(0, 10)
    for (const s of top) {
      const h = s.trail[0]
      g.circle(cx + h.x * k, cy + h.y * k, 2 + Math.min(4, radiusFor(s.mass) / 12)).fill({ color: (SKINS[s.skin] ?? SKINS[0]).glow, alpha: 0.85 })
    }
    if (st.apex) {
      const ax = cx + st.apex.x * k, ay = cy + st.apex.y * k
      const pulse = 4 + 1.5 * Math.sin(this.time * 6)
      g.circle(ax, ay, pulse + 3).stroke({ width: 2, color: 0xff3b5c, alpha: 0.9 })
      g.circle(ax, ay, pulse - 1).fill({ color: 0xff3b5c })
    }
    const me = st.snakes.find((s) => s.id === st.myId && s.alive)
    if (me) {
      const h = me.trail[0]
      g.circle(cx + h.x * k, cy + h.y * k, 4).fill({ color: 0xffffff })
      g.circle(cx + h.x * k, cy + h.y * k, 7).stroke({ width: 1.5, color: 0xffffff, alpha: 0.6 })
    }
  }

  get viewCount(): number {
    return this.views.size
  }
}
