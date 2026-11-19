import { Application } from 'pixi.js'
import { Audio } from './audio'
import { Input } from './input'
import { LocalSession } from './localSession'
import { Scene, type Settings } from './render/scene'
import type { RSnake } from './render/snakeView'
import { CONFIG, lengthFor, stageFor, stageName } from './sim/config'
import type { GameEvent } from './sim/world'

export interface HudState {
  mode: 'menu' | 'playing' | 'dead'
  mass: number
  length: number
  kills: number
  rank: number
  total: number
  stage: number
  stageName: string
  stageProgress: number
  nextStage: string | null
  boosting: boolean
  leaderboard: { id: number; name: string; mass: number; me: boolean; skin: number }[]
  fps: number
  best: number
  feed: { id: number; text: string; t: number }[]
  banner: { text: string; sub: string; t: number } | null
  spectating: string | null
}

export interface DeathInfo {
  killerName: string | null
  cause: 'body' | 'head' | 'wall'
  maxMass: number
  finalMass: number
  kills: number
  seconds: number
  bestRank: number
  newBest: boolean
}

export interface UserSettings extends Settings {
  volume: number
  music: boolean
}

const BEST_KEY = 'ns.best'

/** Owns the Pixi app, the active session, input, audio and the HUD feed. */
export class GameClient {
  app!: Application
  scene!: Scene
  input!: Input
  audio = new Audio()
  session!: LocalSession
  mode: HudState['mode'] = 'menu'
  focusId: number | null = null
  private listeners = new Set<(h: HudState) => void>()
  private deathListeners = new Set<(d: DeathInfo) => void>()
  private fps = 60
  private hudTimer = 0
  private feed: HudState['feed'] = []
  private banner: HudState['banner'] = null
  private feedId = 0
  private wasBoosting = false
  private name = 'Serpent'
  private skin = 0
  private destroyed = false
  best = Number(localStorage.getItem(BEST_KEY) ?? 0)

  async mount(host: HTMLElement): Promise<void> {
    this.app = new Application()
    await this.app.init({
      resizeTo: host,
      antialias: true,
      backgroundColor: 0x070818,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
      powerPreference: 'high-performance',
    })
    if (this.destroyed) {
      this.app.destroy(true)
      return
    }
    this.app.canvas.setAttribute('data-testid', 'game-canvas')
    host.appendChild(this.app.canvas)
    this.scene = new Scene(this.app)
    this.input = new Input(this.app.canvas)
    this.input.onKey = (code) => this.onKey(code)
    this.session = new LocalSession()
    this.app.renderer.on('resize', () => this.scene.resize())
    // Pixi clamps ticker.deltaMS to 1000/minFPS (100 ms), which would run the game in slow
    // motion on very slow devices; measure real elapsed time instead.
    let last = performance.now()
    this.app.ticker.add(() => {
      const now = performance.now()
      this.frame((now - last) / 1000)
      last = now
    })
    ;(window as unknown as { __neurosnake: GameClient }).__neurosnake = this
  }

  applySettings(s: UserSettings): void {
    if (!this.scene) return
    const res = s.quality === 0 ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    if (this.app.renderer.resolution !== res) this.app.renderer.resize(this.app.screen.width, this.app.screen.height, res)
    this.userQuality = s.quality
    this.scene.settings = { quality: s.quality, showNames: s.showNames, minimap: s.minimap }
    this.audio.setVolume(s.volume)
    this.audio.setMusic(s.music)
  }

  onHud(fn: (h: HudState) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  onDeath(fn: (d: DeathInfo) => void): () => void {
    this.deathListeners.add(fn)
    return () => this.deathListeners.delete(fn)
  }

  startSolo(name: string, skin: number): void {
    this.name = name
    this.skin = skin
    this.audio.unlock()
    const p = this.session.spawnPlayer(name, skin)
    this.focusId = p.id
    this.input.targetAngle = p.angle
    this.mode = 'playing'
    this.banner = { text: 'Hatchling', sub: 'Eat. Evolve. Dominate.', t: performance.now() }
    this.emitHud()
  }

  respawn(): void {
    this.startSolo(this.name, this.skin)
  }

  spectate(): void {
    const p = this.session.player
    const killer = this.lastKillerId != null ? this.session.world.getSnake(this.lastKillerId) : undefined
    const target = killer?.alive ? killer : this.session.world.leaderboard()[0]
    if (target) this.focusId = target.id
    void p
  }

  toMenu(): void {
    if (this.session.player) {
      this.session.world.removeSnake(this.session.player.id)
      this.session.player = null
    }
    this.focusId = null
    this.mode = 'menu'
    this.audio.boost(false)
    this.emitHud()
  }

  setTouchBoost(on: boolean): void {
    this.input?.setTouchBoost(on)
  }

  private lastKillerId: number | null = null

  private onKey(code: string): void {
    if (this.mode === 'dead' && code === 'Enter') this.respawn()
  }

  private frame(dt: number): void {
    this.fps += (1 / Math.max(dt, 0.001) - this.fps) * 0.05
    const s = this.session
    const byId = new Map<number, RSnake>()
    for (const sn of s.world.snakes) byId.set(sn.id, sn)
    const events = s.update(dt, (p) => {
      this.input.sample(p.angle)
      p.targetAngle = this.input.targetAngle
      p.boostInput = this.input.boost
    })
    for (const sn of s.world.snakes) byId.set(sn.id, sn)
    this.handleEvents(events, byId)
    this.scene.onEvents(events, byId, s.player?.id ?? null)

    const me = s.player
    const boosting = !!(me?.alive && me.boosting)
    if (boosting !== this.wasBoosting) {
      this.audio.boost(boosting)
      this.wasBoosting = boosting
    }

    this.scene.render(
      {
        snakes: s.world.snakes,
        food: s.world,
        tick: s.world.tick,
        alpha: s.alpha,
        focusId: this.focusId,
        myId: me?.alive ? me.id : null,
        lookAngle: this.input.lookAngle,
      },
      dt,
    )

    this.hudTimer += dt
    if (this.hudTimer > 0.15) {
      this.hudTimer = 0
      this.emitHud()
    }
    this.adaptQuality(dt)
  }

  private perfTimer = 0
  private userQuality = 2

  /**
   * Weak devices (or GPU-less browsers) degrade gracefully: sustained low FPS
   * first drops glow layers, then the render resolution. Saved settings are untouched.
   */
  private adaptQuality(dt: number): void {
    this.perfTimer += dt
    if (this.perfTimer < 2.5) return
    this.perfTimer = 0
    const sc = this.scene
    if (this.fps < 40 && sc.settings.quality > 0) {
      sc.settings = { ...sc.settings, quality: sc.settings.quality - 1 }
    } else if (this.fps < 30 && this.app.renderer.resolution > 1) {
      this.app.renderer.resize(this.app.screen.width, this.app.screen.height, 1)
    } else if (this.fps > 57 && sc.settings.quality < this.userQuality) {
      sc.settings = { ...sc.settings, quality: sc.settings.quality + 1 }
    }
  }

  private pushFeed(text: string): void {
    this.feed = [...this.feed.slice(-4), { id: ++this.feedId, text, t: performance.now() }]
  }

  private handleEvents(events: GameEvent[], byId: Map<number, RSnake>): void {
    const me = this.session.player
    for (const e of events) {
      if (e.type === 'eat' && me && e.id === me.id) this.audio.eat(e.value)
      else if (e.type === 'evolve' && me && e.id === me.id) {
        this.audio.evolve()
        this.banner = { text: stageName(e.stage), sub: 'Evolution reached', t: performance.now() }
      } else if (e.type === 'death') {
        const victim = byId.get(e.id)
        const killer = e.killer != null ? byId.get(e.killer) : undefined
        if (me && e.id === me.id) {
          this.audio.death()
          this.audio.boost(false)
          this.wasBoosting = false
          this.lastKillerId = e.killer
          const newBest = me.stats.maxMass > this.best
          if (newBest) {
            this.best = Math.floor(me.stats.maxMass)
            localStorage.setItem(BEST_KEY, String(this.best))
          }
          this.mode = 'dead'
          const info: DeathInfo = {
            killerName: killer?.name ?? null,
            cause: e.cause,
            maxMass: Math.floor(me.stats.maxMass),
            finalMass: Math.floor(e.mass),
            kills: me.kills,
            seconds: Math.round((this.session.world.tick - me.stats.bornTick) / CONFIG.tickRate),
            bestRank: me.stats.bestRank,
            newBest,
          }
          for (const fn of this.deathListeners) fn(info)
        } else if (me && e.killer === me.id) {
          this.audio.kill()
          this.pushFeed(`You devoured ${victim?.name ?? 'a serpent'}`)
        } else {
          const p = this.scene.headPos.get(me?.id ?? -1)
          if (p) {
            const d = Math.hypot(p.x - e.x, p.y - e.y)
            this.audio.distantDeath(Math.max(0, 1 - d / 1400))
          }
          if (killer && victim && victim.mass > 150) this.pushFeed(`${killer.name} ate ${victim.name}`)
        }
      }
    }
  }

  private emitHud(): void {
    const s = this.session
    const me = s.player
    const lb = s.world.leaderboard()
    const mass = me?.alive ? me.mass : 0
    const stage = stageFor(mass)
    const cur = CONFIG.stages.find((x) => x.id === stage)!
    const next = CONFIG.stages.find((x) => x.id === stage + 1)
    const now = performance.now()
    this.feed = this.feed.filter((f) => now - f.t < 5000)
    if (this.banner && now - this.banner.t > 3200) this.banner = null
    const focus = this.focusId != null ? s.world.getSnake(this.focusId) : undefined
    const h: HudState = {
      mode: this.mode,
      mass: Math.floor(mass),
      length: Math.round(lengthFor(mass)),
      kills: me?.kills ?? 0,
      rank: me?.alive ? lb.indexOf(me) + 1 : 0,
      total: lb.length,
      stage,
      stageName: stageName(stage),
      stageProgress: next ? (mass - cur.mass) / (next.mass - cur.mass) : 1,
      nextStage: next?.name ?? null,
      boosting: !!me?.boosting,
      leaderboard: lb.slice(0, 10).map((x) => ({ id: x.id, name: x.name, mass: Math.floor(x.mass), me: x === me, skin: x.skin })),
      fps: Math.round(this.fps),
      best: this.best,
      feed: this.feed,
      banner: this.banner,
      spectating: this.mode === 'dead' && focus && focus !== me && focus.alive ? focus.name : null,
    }
    for (const fn of this.listeners) fn(h)
  }

  destroy(): void {
    this.destroyed = true
    this.input?.dispose()
    this.audio.boost(false)
    // if init() is still pending, mount() destroys the app once it resolves
    if (this.scene) this.app.destroy(true, { children: true })
  }
}
