import { botThink, makeBrain, type BotBrain } from './sim/bots'
import { CONFIG, DT } from './sim/config'
import { BASE_SKINS, BOT_NAMES } from './sim/skins'
import { World, type GameEvent, type Snake } from './sim/world'

/** Offline Solo Survival: the full simulation runs in the browser against algorithmic bots. */
export class LocalSession {
  readonly world: World
  readonly brains = new Map<number, BotBrain>()
  player: Snake | null = null
  private acc = 0
  private respawnQueue: { at: number }[] = []
  private usedNames = new Set<string>()
  alpha = 0

  constructor(seed = (Date.now() & 0xffffffff) >>> 0, bots = CONFIG.bots.count) {
    this.world = new World(seed)
    for (let i = 0; i < bots; i++) this.spawnBot(i < 3 ? 120 + i * 140 : undefined)
    // let the world settle so the arena looks alive immediately
    for (let i = 0; i < 40; i++) this.tick(null)
  }

  private spawnBot(mass?: number): void {
    const rng = this.world.rng
    const free = BOT_NAMES.filter((n) => !this.usedNames.has(n))
    let name = free.length ? rng.pick(free) : rng.pick(BOT_NAMES) + ' ' + rng.int(2, 99)
    while (this.usedNames.has(name)) name = rng.pick(BOT_NAMES) + ' ' + rng.int(2, 99)
    this.usedNames.add(name)
    const s = this.world.spawnSnake(name, rng.int(0, BASE_SKINS.length - 1), true, mass ?? CONFIG.snake.startMass + rng.int(0, 40), rng.int(0, 4))
    s.shieldTicks = 0
    this.brains.set(s.id, makeBrain(rng))
  }

  spawnPlayer(name: string, skin: number, cls = 0): Snake {
    if (this.player) this.world.removeSnake(this.player.id)
    this.player = this.world.spawnSnake(name, skin, false, undefined, cls)
    return this.player
  }

  /** Advance by real elapsed time; returns events produced by all ticks run. */
  update(dt: number, control: ((s: Snake) => void) | null): GameEvent[] {
    // catch up fully on slow frames (sim is cheap), but never more than 1 s at once
    this.acc = Math.min(this.acc + dt, 1)
    const out: GameEvent[] = []
    while (this.acc >= DT) {
      this.acc -= DT
      out.push(...this.tick(control))
    }
    this.alpha = this.acc / DT
    return out
  }

  private tick(control: ((s: Snake) => void) | null): GameEvent[] {
    const w = this.world
    // dead bots stay in the list for one tick so death effects can read their bodies
    if (w.snakes.some((s) => !s.alive && s.isBot)) w.snakes = w.snakes.filter((s) => s.alive || (!s.isBot && !s.apex))
    if (this.player?.alive && control) control(this.player)
    for (const s of w.snakes) {
      if (!s.alive || !s.isBot) continue
      const b = this.brains.get(s.id)
      if (b) botThink(w, s, b)
    }
    w.step()
    for (const e of w.events) {
      if (e.type === 'death') {
        const s = w.getSnake(e.id)
        if (s?.isBot) {
          this.usedNames.delete(s.name)
          this.brains.delete(s.id)
          this.respawnQueue.push({ at: w.tick + 40 + w.rng.int(0, 60) })
        }
      }
    }
    const due = this.respawnQueue.filter((r) => r.at <= w.tick)
    if (due.length) {
      this.respawnQueue = this.respawnQueue.filter((r) => r.at > w.tick)
      for (let i = 0; i < due.length; i++) this.spawnBot()
    }
    return w.events
  }
}
