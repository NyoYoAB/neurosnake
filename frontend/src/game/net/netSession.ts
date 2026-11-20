import { DT } from '../sim/config'
import type { GameEvent, Snake } from '../sim/world'
import { guestToken, wsUrl } from './api'
import type { Award } from './api'
import { NetWorld, type DeadInfo, type Snapshot } from './netWorld'

export type NetStatus = 'connecting' | 'live' | 'reconnecting' | 'closed'

export interface NetOptions {
  mode: 'quick' | 'private'
  code?: string
  name: string
  skin: number
  cls: number
  view: () => { vw: number; vh: number }
}

const PROTOCOL = 1

type Msg = { t: string } & Record<string, unknown>
const RETRY_MS = [400, 1000, 2000, 3000, 4000, 5000]
/** snapshots kept in hand before playback starts / target buffer depth */
const BUFFER_TARGET = 2

/**
 * Online session: the server runs the simulation, this class buffers its snapshots and plays
 * them back one per tick so the renderer can interpolate exactly as in offline play.
 */
export class NetSession {
  readonly world = new NetWorld()
  player: Snake | null = null
  alpha = 0
  status: NetStatus = 'connecting'
  error: string | null = null
  room: string | null = null
  mode: 'quick' | 'private'
  ping = 0
  onStatus: (s: NetStatus, err: string | null) => void = () => {}
  /** called with the death report just before the death event is delivered */
  onDead: (d: DeadInfo) => void = () => {}
  /** rewards decided by the server after a life (they can arrive before the death plays back) */
  onAward: (a: Award) => void = () => {}
  /** the server's report on our last death */
  lastDead: DeadInfo | null = null

  private ws: WebSocket | null = null
  private buffer: Snapshot[] = []
  private started = false
  private acc = 0
  private retries = 0
  private everLive = false
  private closedByUs = false
  private lastSent = { a: 99, b: false, t: 0 }
  private lastView = { vw: 0, vh: 0, t: 0 }
  private pingTimer = 0
  private token = ''

  constructor(private opts: NetOptions) {
    this.mode = opts.mode
  }

  async connect(): Promise<void> {
    this.setStatus(this.everLive ? 'reconnecting' : 'connecting')
    try {
      this.token = await guestToken(this.opts.name)
    } catch (e) {
      this.fail(e instanceof Error && e.message ? `Server unreachable (${e.message})` : 'Server unreachable')
      return
    }
    if (this.closedByUs) return
    const ws = new WebSocket(wsUrl())
    this.ws = ws
    ws.onopen = () => {
      const v = this.opts.view()
      ws.send(
        JSON.stringify({
          t: 'hello',
          v: PROTOCOL,
          token: this.token,
          name: this.opts.name,
          skin: this.opts.skin,
          cls: this.opts.cls,
          mode: this.opts.mode,
          code: this.opts.code,
          vw: clampView(v.vw),
          vh: clampView(v.vh),
        }),
      )
    }
    ws.onmessage = (ev) => this.onMessage(ev.data as string)
    ws.onclose = (ev) => {
      if (this.ws !== ws) return
      this.ws = null
      if (this.closedByUs || this.status === 'closed') return
      // 4000-4003: the server refused us on purpose; anything else is a network hiccup
      const fatal = ev.code >= 4000 && ev.code <= 4099 && ev.code !== 4029
      if (!fatal && this.everLive && this.retries < RETRY_MS.length) {
        this.setStatus('reconnecting')
        setTimeout(() => void this.connect(), RETRY_MS[this.retries++])
      } else {
        this.fail(this.error ?? (this.everLive ? 'Connection lost' : 'Could not join the arena'))
      }
    }
  }

  private onMessage(raw: string): void {
    let parsed: Msg | Msg[]
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    // the server coalesces queued messages into an array when it is behind
    if (Array.isArray(parsed)) for (const m of parsed) this.handle(m)
    else this.handle(parsed)
  }

  private handle(m: Msg): void {
    if (m.t === 's') {
      const snap = m as unknown as Snapshot
      if (snap.full) {
        // resync: drop anything older, start fresh
        this.buffer = []
        this.started = false
      }
      this.buffer.push(snap)
    } else if (m.t === 'welcome') {
      this.room = m.room as string
      this.everLive = true
      this.retries = 0
      this.setStatus('live')
    } else if (m.t === 'award') {
      this.onAward(m as unknown as Award)
    } else if (m.t === 'pong') {
      this.ping = Math.round(performance.now() - (m.c as number))
    } else if (m.t === 'error') {
      this.error = (m.message as string) || 'Server error'
    }
  }

  private setStatus(s: NetStatus): void {
    this.status = s
    this.onStatus(s, this.error)
  }

  private fail(msg: string): void {
    this.error = msg
    this.setStatus('closed')
  }

  send(o: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(o))
  }

  respawn(name: string, skin: number, cls: number): void {
    this.opts.name = name
    this.opts.skin = skin
    this.opts.cls = cls
    this.send({ t: 'spawn', name, skin, cls })
  }

  close(): void {
    this.closedByUs = true
    if (this.ws) {
      this.send({ t: 'leave' })
      this.ws.close(1000)
      this.ws = null
    }
    this.status = 'closed'
  }

  /** Plays buffered snapshots against real time; returns the events of every applied tick. */
  update(dt: number, control: ((s: Snake) => void) | null): GameEvent[] {
    const out: GameEvent[] = []
    const n = this.buffer.length
    if (!this.started) {
      if (n >= BUFFER_TARGET || this.buffer[0]?.full) this.started = n > 0
      if (!this.started) return out
    }
    // badly behind (tab was hidden, network burst): jump close to live
    if (n > 12) {
      while (this.buffer.length > BUFFER_TARGET) out.push(...this.applyNext())
      this.acc = 0
    }
    // gently speed up or slow down playback to keep the buffer near its target
    const rate = n > BUFFER_TARGET + 1 ? Math.min(1.35, 1 + (n - BUFFER_TARGET - 1) * 0.06) : n === 0 ? 0.9 : 1
    this.acc += dt * rate
    while (this.acc >= DT && this.buffer.length) {
      this.acc -= DT
      out.push(...this.applyNext())
    }
    if (!this.buffer.length) this.acc = Math.min(this.acc, DT)
    this.alpha = Math.min(1, this.acc / DT)

    const me = this.player
    if (me?.alive && control) {
      control(me)
      this.sendInput(me)
    }
    this.housekeeping()
    return out
  }

  private applyNext(): GameEvent[] {
    const snap = this.buffer.shift()!
    const { events, dead } = this.world.apply(snap)
    const youId = this.world.youId
    if (youId != null) {
      const me = this.world.getSnake(youId)
      if (me && me !== this.player) {
        // keep our local steering intent when the server object is replaced
        if (this.player?.alive) {
          me.targetAngle = this.player.targetAngle
          me.boostInput = this.player.boostInput
        } else me.targetAngle = me.angle
        this.player = me
      }
    }
    if (dead && this.player && dead.id === this.player.id) {
      const p = this.player
      p.alive = false
      p.kills = dead.kills
      p.stats.maxMass = Math.max(p.stats.maxMass, dead.maxMass)
      p.stats.bestRank = dead.bestRank
      p.stats.bornTick = this.world.tick - dead.seconds / DT
      this.lastDead = dead
      this.onDead(dead)
    }
    return events
  }

  private sendInput(me: Snake): void {
    const now = performance.now()
    const a = me.targetAngle
    const changed = Math.abs(a - this.lastSent.a) > 0.015 || me.boostInput !== this.lastSent.b
    const ability = me.abilityInput
    const mutation = me.mutInput
    const pick = me.pickInput
    if (pick >= 0) {
      me.pickInput = -1
      this.send({ t: 'up', i: pick })
      me.offer = [] // hide the cards at once; the next snapshot confirms
    }
    if (ability || mutation || (changed && now - this.lastSent.t > 33) || now - this.lastSent.t > 500) {
      me.abilityInput = false
      me.mutInput = false
      const msg: { t: 'in'; a: number; b: boolean; x?: true; m?: true } = { t: 'in', a: Math.round(a * 1000) / 1000, b: me.boostInput }
      if (ability) msg.x = true
      if (mutation) msg.m = true
      this.send(msg)
      this.lastSent = { a, b: me.boostInput, t: now }
    }
  }

  private housekeeping(): void {
    const now = performance.now()
    if (now - this.pingTimer > 2000) {
      this.pingTimer = now
      this.send({ t: 'ping', c: now })
    }
    if (now - this.lastView.t > 1000) {
      const v = this.opts.view()
      const vw = clampView(v.vw), vh = clampView(v.vh)
      if (Math.abs(vw - this.lastView.vw) > this.lastView.vw * 0.1 || Math.abs(vh - this.lastView.vh) > this.lastView.vh * 0.1) {
        this.send({ t: 'view', vw, vh })
        this.lastView = { vw, vh, t: now }
      } else this.lastView.t = now
    }
  }
}

function clampView(v: number): number {
  return Math.round(Math.max(200, Math.min(4000, v)))
}
