import { SKINS } from './sim/skins'
import type { Award } from './net/api'
import { Application } from 'pixi.js'
import { Audio } from './audio'
import { Input } from './input'
import { LocalSession } from './localSession'
import { NetSession, type NetStatus } from './net/netSession'
import { Scene, type Settings } from './render/scene'
import type { RSnake } from './render/snakeView'
import { BIOME_HINTS, BIOME_NAMES } from './sim/biomeHints'
import { biomeIndex } from './sim/terrain'
import { CONFIG, MUTATIONS, UPGRADES, classOf, lengthFor, stageFor, stageName, upgradeBonus } from './sim/config'
import type { ApexInfo, ApexPhase, DeathCause, GameEvent } from './sim/world'

export type GameMode = 'menu' | 'connecting' | 'playing' | 'dead'

export interface NetHud {
  status: NetStatus
  error: string | null
  room: string | null
  mode: 'quick' | 'private'
  ping: number
}

export interface HudState {
  mode: GameMode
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
  net: NetHud | null
  ability: { cls: number; name: string; ability: string; ready: number; active: boolean; seconds: number }
  /** evolution upgrades on offer (empty when no choice is pending) */
  offer: { id: number; key: string; name: string; desc: string; level: number; max: number }[]
  /** upgrades owned this life */
  ups: { id: number; key: string; name: string; level: number }[]
  instinct: { ready: number; active: boolean; seconds: number }
  /** held mutation (null when none) */
  mutation: { kind: number; key: string; name: string; desc: string; seconds: number; ready: number } | null
  /** running mutation effect name, if any */
  mutating: string | null
  /** your head is inside an active energy storm */
  inStorm: boolean
  /** a storm exists somewhere in the arena */
  storm: boolean
  /** biome under your head */
  biome: string
  /** the Apex while it roams (null otherwise) */
  apex: { name: string; left: number; slain: number; seconds: number } | null
}

export interface DeathInfo {
  killerName: string | null
  cause: DeathCause
  maxMass: number
  finalMass: number
  kills: number
  seconds: number
  bestRank: number
  newBest: boolean
  online: boolean
  /** XP the server awarded (online lives only) */
  xp: number | null
}

export interface UserSettings extends Settings {
  volume: number
  music: boolean
}

export interface OnlineOptions {
  mode: 'quick' | 'private'
  code?: string
}

const BEST_KEY = 'ns.best'

type Session = LocalSession | NetSession

/** Owns the Pixi app, the active session (offline or online), input, audio and the HUD feed. */
export class GameClient {
  app!: Application
  scene!: Scene
  input!: Input
  audio = new Audio()
  /** offline world: Solo Survival, and the live attract-mode arena behind the menu */
  local!: LocalSession
  session!: Session
  mode: GameMode = 'menu'
  focusId: number | null = null
  private listeners = new Set<(h: HudState) => void>()
  private deathListeners = new Set<(d: DeathInfo) => void>()
  private awardListeners = new Set<(a: Award) => void>()
  private fps = 60
  private hudTimer = 0
  private feed: HudState['feed'] = []
  private banner: HudState['banner'] = null
  private feedId = 0
  private wasBoosting = false
  private name = 'Serpent'
  private skin = 0
  private cls = 0
  /** Predator Instinct timers (performance.now() ms) */
  private instinctUntil = 0
  private seenStorms = new Set<number>()
  private lastBiome = -1
  private prevBiome = -1
  private biomeAt = 0
  private instinctReadyAt = 0
  private destroyed = false
  private lastKillerId: number | null = null
  best = Number(localStorage.getItem(BEST_KEY) ?? 0)

  get net(): NetSession | null {
    return this.session instanceof NetSession ? this.session : null
  }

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
    this.local = new LocalSession()
    this.session = this.local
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

  onAward(fn: (a: Award) => void): () => void {
    this.awardListeners.add(fn)
    return () => this.awardListeners.delete(fn)
  }

  onDeath(fn: (d: DeathInfo) => void): () => void {
    this.deathListeners.add(fn)
    return () => this.deathListeners.delete(fn)
  }

  startSolo(name: string, skin: number, cls = this.cls): void {
    this.leaveOnline()
    this.name = name
    this.skin = skin
    this.cls = cls
    this.audio.unlock()
    this.resetInstinct()
    const p = this.local.spawnPlayer(name, skin, cls)
    this.focusId = p.id
    this.input.targetAngle = p.angle
    this.mode = 'playing'
    this.banner = { text: 'Hatchling', sub: 'Eat. Evolve. Dominate.', t: performance.now() }
    this.emitHud()
  }

  /** Joins an online arena; the HUD reports progress through `net.status`. */
  startOnline(name: string, skin: number, opts: OnlineOptions, cls = this.cls): void {
    this.leaveOnline()
    if (this.local.player) {
      this.local.world.removeSnake(this.local.player.id)
      this.local.player = null
    }
    this.name = name
    this.skin = skin
    this.cls = cls
    this.resetInstinct()
    this.audio.unlock()
    const net = new NetSession({
      mode: opts.mode,
      code: opts.code,
      name,
      skin,
      cls,
      view: () => this.viewHalfSize(),
    })
    net.onStatus = () => this.emitHud()
    net.onAward = (a) => {
      for (const m of a.missions) this.pushFeed(`Mission complete: ${m.title} (+${m.reward} XP)`)
      for (const x of a.achievements) this.pushFeed(`Achievement unlocked: ${x.name}`)
      if (a.levelUp) this.pushFeed(`Level up! You are now level ${a.level}`)
      for (const id of a.skins ?? []) this.pushFeed(`New skin unlocked: ${SKINS[id]?.name ?? 'a new skin'}`)
      this.audio.evolve()
      for (const fn of this.awardListeners) fn(a)
    }
    this.session = net
    this.focusId = null
    this.mode = 'connecting'
    this.feed = []
    this.emitHud()
    void net.connect()
  }

  private viewHalfSize(): { vw: number; vh: number } {
    // ask for what we see now, with room for the camera zooming out as we grow
    const z = Math.max(0.3, this.scene.cam.zoom * 0.85)
    return { vw: this.app.screen.width / 2 / z, vh: this.app.screen.height / 2 / z }
  }

  private leaveOnline(): void {
    const net = this.net
    if (net) {
      net.close()
      this.session = this.local
    }
  }

  respawn(): void {
    const net = this.net
    if (net) {
      net.respawn(this.name, this.skin, this.cls)
      this.mode = 'connecting'
      this.emitHud()
    } else this.startSolo(this.name, this.skin)
  }

  spectate(): void {
    if (this.net) return // the server already follows our killer, or the leader
    const killer = this.lastKillerId != null ? this.session.world.getSnake(this.lastKillerId) : undefined
    const target = killer?.alive ? killer : this.session.world.leaderboard()[0]
    if (target) this.focusId = target.id
  }

  toMenu(): void {
    this.leaveOnline()
    if (this.local.player) {
      this.local.world.removeSnake(this.local.player.id)
      this.local.player = null
    }
    this.focusId = null
    this.mode = 'menu'
    this.feed = [] // game messages do not belong over the menu
    this.audio.boost(false)
    this.wasBoosting = false
    this.emitHud()
  }

  setTouchBoost(on: boolean): void {
    this.input?.setTouchBoost(on)
  }

  /** on-screen ability button */
  useAbility(): void {
    this.input?.triggerAbility()
  }

  /** on-screen mutation button */
  useMutation(): void {
    this.input?.triggerMutation()
  }

  /** choose one of the offered evolution upgrades */
  pickUpgrade(i: number): void {
    const p = this.session?.player
    if (this.mode !== 'playing' || !p?.alive || i < 0 || i >= p.offer.length) return
    p.pickInput = i
    this.emitHud()
  }

  /** Predator Instinct: a short sensory burst (client-side; it only shows what you already receive) */
  useInstinct(): void {
    const now = performance.now()
    if (this.mode !== 'playing' || now < this.instinctReadyAt) return
    this.instinctUntil = now + CONFIG.instinct.duration * 1000
    this.instinctReadyAt = now + CONFIG.instinct.cooldown * 1000
    this.audio.instinct()
    this.emitHud()
  }

  private resetInstinct(): void {
    this.instinctUntil = 0
    this.instinctReadyAt = 0
  }

  private onKey(code: string): void {
    if (this.mode === 'dead' && code === 'Enter') this.respawn()
    if (this.mode !== 'playing') return
    if (code === 'KeyR') this.useInstinct()
    else if (code === 'Digit1' || code === 'Numpad1') this.pickUpgrade(0)
    else if (code === 'Digit2' || code === 'Numpad2') this.pickUpgrade(1)
    else if (code === 'Digit3' || code === 'Numpad3') this.pickUpgrade(2)
  }

  private frame(dt: number): void {
    this.fps += (1 / Math.max(dt, 0.001) - this.fps) * 0.05
    // the offline arena keeps living behind menus (and is paused while online)
    if (this.session !== this.local && this.mode === 'menu') this.session = this.local
    const s = this.session
    const byId = new Map<number, RSnake>()
    for (const sn of s.world.snakes) byId.set(sn.id, sn)
    const events = s.update(dt, (p) => {
      this.input.sample(p.angle)
      p.targetAngle = this.input.targetAngle
      p.boostInput = this.input.boost
      if (this.input.consumeAbility()) p.abilityInput = true
      if (this.input.consumeMutation() && p.mut >= 0) p.mutInput = true
    })
    for (const sn of s.world.snakes) if (!byId.has(sn.id)) byId.set(sn.id, sn)
    this.handleEvents(events, byId)
    this.scene.onEvents(events, byId, s.player?.id ?? null)

    const net = this.net
    if (net) {
      if (this.mode === 'connecting' && net.player?.alive) {
        this.mode = 'playing'
        this.focusId = net.player.id
        this.input.targetAngle = net.player.angle
        this.banner = { text: stageName(net.player.stage), sub: net.mode === 'private' ? `Arena ${net.room}` : 'Quick Play', t: performance.now() }
        this.emitHud()
      } else if (this.mode === 'dead' || this.mode === 'connecting') {
        if (net.world.focusId != null) this.focusId = net.world.focusId
      }
    }

    for (const st of s.world.storms) {
      if (this.seenStorms.has(st.id)) continue
      this.seenStorms.add(st.id)
      if (this.mode === 'playing') {
        this.audio.storm()
        this.pushFeed('An energy storm is forming!')
      }
    }

    const me = s.player
    if (me?.alive && this.mode === 'playing') {
      const h = me.trail[0]
      const b = biomeIndex(h.x, h.y)
      const now = performance.now()
      if (b !== this.lastBiome) {
        // announce a new region, but not when hopping straight back across a border
        const hop = b === this.prevBiome && now - this.biomeAt < 2500
        if (this.lastBiome >= 0 && !hop) this.pushFeed(BIOME_HINTS[b])
        this.prevBiome = this.lastBiome
        this.lastBiome = b
        this.biomeAt = now
      }
    } else this.lastBiome = -1
    const boosting = !!(me?.alive && me.boosting)
    if (boosting !== this.wasBoosting) {
      this.audio.boost(boosting)
      this.wasBoosting = boosting
    }

    // online, your own serpent is drawn ahead of the server (client-side prediction)
    const shown = this.net?.display
    this.scene.render(
      {
        snakes: shown ? s.world.snakes.map((sn) => (sn.id === shown.id ? shown : sn)) : s.world.snakes,
        food: s.world,
        tick: s.world.tick,
        alpha: s.alpha,
        focusId: this.focusId,
        myId: me?.alive ? me.id : null,
        lookAngle: this.input.lookAngle,
        instinct: this.instinctStrength(),
        storms: s.world.storms,
        apex: this.apexInfo(),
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

  private instinctStrength(): number {
    if (this.mode !== 'playing') return 0
    const left = this.instinctUntil - performance.now()
    if (left <= 0) return 0
    const total = CONFIG.instinct.duration * 1000
    return Math.min(1, (total - left) / 250, left / 500)
  }

  private pushFeed(text: string): void {
    this.feed = [...this.feed.slice(-4), { id: ++this.feedId, text, t: performance.now() }]
  }

  private handleEvents(events: GameEvent[], byId: Map<number, RSnake>): void {
    const me = this.session.player
    const playing = this.mode === 'playing'
    for (const e of events) {
      if (e.type === 'eat' && me && e.id === me.id) this.audio.eat(e.value)
      else if (e.type === 'ability' && me && e.id === me.id) this.audio.ability(e.cls)
      else if (e.type === 'mutation' && me && e.id === me.id) {
        this.audio.fragment()
        const k = MUTATIONS.kinds[e.kind]
        if (k) this.pushFeed(`Mutation: ${k.name}! Press F`)
      } else if (e.type === 'mutate' && me && e.id === me.id) this.audio.mutate(e.kind)
      else if (e.type === 'warp' && me && e.id === me.id) this.audio.warp()
      else if (e.type === 'bite' && me && e.id === me.id) this.audio.bite()
      else if (e.type === 'apex') this.apexEvent(e.phase, e.by, byId)
      else if (e.type === 'upgrade' && me && e.id === me.id) {
        this.audio.upgrade()
        const u = UPGRADES[e.up]
        if (u) this.pushFeed(`Evolved: ${u.name}`)
      }
      else if (e.type === 'evolve' && me && e.id === me.id) {
        this.audio.evolve()
        this.banner = { text: stageName(e.stage), sub: 'Evolution reached', t: performance.now() }
      } else if (e.type === 'death') {
        const victim = byId.get(e.id)
        const killer = e.killer != null ? byId.get(e.killer) : undefined
        const victimName = victim?.name ?? e.vn
        const killerName = killer?.name ?? e.kn ?? null
        if (me && e.id === me.id && playing) {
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
            killerName,
            cause: e.cause,
            maxMass: Math.floor(me.stats.maxMass),
            finalMass: Math.floor(e.mass),
            kills: me.kills,
            seconds: Math.max(0, Math.round((this.session.world.tick - me.stats.bornTick) / CONFIG.tickRate)),
            bestRank: me.stats.bestRank,
            newBest,
            online: !!this.net,
            xp: this.net?.lastDead?.id === me.id ? (this.net.lastDead.xp ?? null) : null,
          }
          for (const fn of this.deathListeners) fn(info)
        } else if (me && e.killer === me.id) {
          this.audio.kill()
          this.pushFeed(`You devoured ${victimName ?? 'a serpent'}`)
        } else {
          const p = this.scene.headPos.get(me?.id ?? -1)
          if (p) {
            const d = Math.hypot(p.x - e.x, p.y - e.y)
            this.audio.distantDeath(Math.max(0, 1 - d / 1400))
          }
          // the Apex's end has its own announcement
          if (killerName && victimName && e.mass > 150 && victimName !== CONFIG.apex.name) this.pushFeed(`${killerName} ate ${victimName}`)
        }
      }
    }
  }

  private apexInfo(): ApexInfo | null {
    const s = this.session
    return s instanceof NetSession ? s.world.apex : s.world.apexInfo()
  }

  private apexEvent(phase: ApexPhase, by: number | null, byId: Map<number, RSnake>): void {
    const name = CONFIG.apex.name
    const me = this.session.player
    if (phase === 'warn') {
      this.audio.apex()
      this.banner = { text: 'Apex', sub: `The ${name} rises from the deep`, t: performance.now() }
      this.pushFeed(`The ${name} is coming: bite its glowing tail, never its body`)
    } else if (phase === 'slain') {
      const mine = by != null && me?.alive && by === me.id
      const who = by != null ? byId.get(by)?.name : undefined
      this.audio.kill()
      this.banner = { text: mine ? 'Apex slain' : 'Feast!', sub: mine ? `You brought down the ${name}` : `The ${name} has fallen`, t: performance.now() }
      this.pushFeed(mine ? `You slew the ${name}!` : who ? `${who} slew the ${name}!` : `The ${name} has fallen!`)
    } else if (phase === 'leave') this.pushFeed(`The ${name} returns to the deep`)
  }

  private ranking(): { top: HudState['leaderboard']; rank: number; total: number } {
    const s = this.session
    const me = s.player
    if (s instanceof NetSession) {
      const w = s.world
      return {
        top: w.top.map((x) => ({ ...x, mass: Math.floor(x.mass), me: !!me?.alive && x.id === me.id })),
        rank: me?.alive ? w.rank : 0,
        total: w.total,
      }
    }
    const lb = s.world.leaderboard()
    return {
      top: lb.slice(0, 10).map((x) => ({ id: x.id, name: x.name, mass: Math.floor(x.mass), me: x === me, skin: x.skin })),
      rank: me?.alive ? lb.indexOf(me) + 1 : 0,
      total: lb.length,
    }
  }

  private emitHud(): void {
    if (!this.session) return
    const s = this.session
    const me = s.player
    const mass = me?.alive ? me.mass : 0
    const stage = stageFor(mass)
    const cur = CONFIG.stages.find((x) => x.id === stage)!
    const next = CONFIG.stages.find((x) => x.id === stage + 1)
    const now = performance.now()
    this.feed = this.feed.filter((f) => now - f.t < 5000)
    if (this.banner && now - this.banner.t > 3200) this.banner = null
    const focus = this.focusId != null ? s.world.getSnake(this.focusId) : undefined
    const rk = this.ranking()
    const net = this.net
    const kls = classOf(me?.cls ?? this.cls)
    const ups = me?.alive ? me.ups : []
    const cdTotal = Math.round(kls.cooldown * CONFIG.tickRate * (1 - upgradeBonus(ups, 'cooldown')))
    const cd = me?.alive ? me.abilityCd : 0
    const h: HudState = {
      mode: this.mode,
      mass: Math.floor(mass),
      length: Math.round(lengthFor(mass)),
      kills: me?.kills ?? 0,
      rank: rk.rank,
      total: rk.total,
      stage,
      stageName: stageName(stage),
      stageProgress: next ? (mass - cur.mass) / (next.mass - cur.mass) : 1,
      nextStage: next?.name ?? null,
      boosting: !!me?.boosting,
      leaderboard: rk.top,
      fps: Math.round(this.fps),
      best: this.best,
      feed: this.feed,
      banner: this.banner,
      spectating: this.mode === 'dead' && focus && focus !== me && focus.alive ? focus.name : null,
      net: net ? { status: net.status, error: net.error, room: net.room, mode: net.mode, ping: net.ping } : null,
      ability: {
        cls: kls.id,
        name: kls.name,
        ability: kls.ability,
        ready: cdTotal ? 1 - cd / cdTotal : 1,
        active: !!me?.alive && me.abilityTicks > 0,
        seconds: Math.ceil(cd / CONFIG.tickRate),
      },
      offer: me?.alive && this.mode === 'playing'
        ? me.offer.map((id) => {
            const u = UPGRADES[id]
            return { id, key: u.key, name: u.name, desc: u.desc, level: ups[id] ?? 0, max: u.max }
          })
        : [],
      ups: UPGRADES.filter((u) => (ups[u.id] ?? 0) > 0).map((u) => ({ id: u.id, key: u.key, name: u.name, level: ups[u.id] })),
      mutation:
        me?.alive && me.mut >= 0
          ? {
              kind: me.mut,
              key: MUTATIONS.kinds[me.mut].key,
              name: MUTATIONS.kinds[me.mut].name,
              desc: MUTATIONS.kinds[me.mut].desc,
              seconds: Math.ceil(me.mutHold / CONFIG.tickRate),
              ready: me.mutHold / (MUTATIONS.hold * CONFIG.tickRate),
            }
          : null,
      mutating: me?.alive && me.mutTicks > 0 && me.mutActive >= 0 ? MUTATIONS.kinds[me.mutActive].name : null,
      inStorm: !!me?.alive && s.world.storms.some((st) => {
        const h = me.trail[0]
        return st.age >= CONFIG.storms.warmup * CONFIG.tickRate && Math.hypot(h.x - st.x, h.y - st.y) <= st.r
      }),
      storm: s.world.storms.length > 0,
      biome: BIOME_NAMES[me?.alive ? biomeIndex(me.trail[0].x, me.trail[0].y) : 0],
      apex: (() => {
        const a = this.apexInfo()
        return a ? { name: CONFIG.apex.name, left: a.left, slain: CONFIG.apex.slainFrac, seconds: Math.ceil(a.ticks / CONFIG.tickRate) } : null
      })(),
      instinct: {
        ready: now >= this.instinctReadyAt ? 1 : 1 - (this.instinctReadyAt - now) / (CONFIG.instinct.cooldown * 1000),
        active: now < this.instinctUntil,
        seconds: Math.max(0, Math.ceil((this.instinctReadyAt - now) / 1000)),
      },
    }
    for (const fn of this.listeners) fn(h)
  }

  destroy(): void {
    this.destroyed = true
    this.net?.close()
    this.input?.dispose()
    this.audio.boost(false)
    // if init() is still pending, mount() destroys the app once it resolves
    if (this.scene) this.app.destroy(true, { children: true })
  }
}
