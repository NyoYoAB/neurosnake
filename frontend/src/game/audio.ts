/** All sound is synthesized with WebAudio at runtime: no sample files, no external services. */
type SrcGain = GainNode & { src?: AudioBufferSourceNode }

export class Audio {
  private ctx: AudioContext | null = null
  private master!: GainNode
  private sfx!: GainNode
  private musicGain!: GainNode
  private boostGain: SrcGain | null = null
  private lastEat = 0
  private eatCombo = 0
  private musicNodes: OscillatorNode[] = []
  private musicTimer: number | null = null
  private musicFilter: BiquadFilterNode | null = null
  volume = 0.7
  music = true

  private ensure(): AudioContext | null {
    if (this.ctx) return this.ctx
    const AC = window.AudioContext
    if (!AC) return null
    this.ctx = new AC()
    this.master = this.ctx.createGain()
    this.master.gain.value = this.volume
    this.master.connect(this.ctx.destination)
    this.sfx = this.ctx.createGain()
    this.sfx.connect(this.master)
    this.musicGain = this.ctx.createGain()
    this.musicGain.gain.value = 0
    this.musicGain.connect(this.master)
    return this.ctx
  }

  unlock(): void {
    const c = this.ensure()
    if (c && c.state === 'suspended') void c.resume()
    if (this.music) this.startMusic()
  }

  setVolume(v: number): void {
    this.volume = v
    if (this.ctx) this.master.gain.value = v
  }

  setMusic(on: boolean): void {
    this.music = on
    if (on) this.startMusic()
    else this.stopMusic()
  }

  private tone(freq: number, dur: number, type: OscillatorType, gain: number, slideTo?: number, delay = 0): void {
    const c = this.ctx
    if (!c) return
    const t = c.currentTime + delay
    const o = c.createOscillator()
    const g = c.createGain()
    o.type = type
    o.frequency.setValueAtTime(freq, t)
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    o.connect(g).connect(this.sfx)
    o.start(t)
    o.stop(t + dur + 0.02)
  }

  private noise(dur: number, gain: number, freq: number, q = 1): void {
    const c = this.ctx
    if (!c) return
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate)
    const d = buf.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length)
    const src = c.createBufferSource()
    src.buffer = buf
    const f = c.createBiquadFilter()
    f.type = 'lowpass'
    f.frequency.value = freq
    f.Q.value = q
    const g = c.createGain()
    g.gain.value = gain
    src.connect(f).connect(g).connect(this.sfx)
    src.start()
  }

  eat(value: number): void {
    if (!this.ctx) return
    const now = performance.now()
    if (now - this.lastEat < 45) return
    this.eatCombo = now - this.lastEat < 400 ? Math.min(this.eatCombo + 1, 14) : 0
    this.lastEat = now
    const base = 520 * Math.pow(2, this.eatCombo / 12)
    this.tone(base, 0.09, 'sine', 0.05 + value * 0.01, base * 1.5)
  }

  kill(): void {
    if (!this.ctx) return
    const notes = [0, 4, 7, 12]
    notes.forEach((n, i) => this.tone(440 * Math.pow(2, n / 12), 0.35, 'triangle', 0.09, undefined, i * 0.06))
    this.noise(0.4, 0.25, 1800)
  }

  death(): void {
    if (!this.ctx) return
    this.tone(180, 0.9, 'sawtooth', 0.12, 40)
    this.noise(0.9, 0.5, 900)
  }

  distantDeath(vol: number): void {
    if (!this.ctx || vol < 0.03) return
    this.tone(120, 0.4, 'sine', 0.12 * vol, 50)
    this.noise(0.3, 0.2 * vol, 500)
  }

  /** a distinct cue per class ability */
  ability(cls: number): void {
    if (!this.ctx) return
    if (cls === 0) this.tone(220, 0.25, 'sawtooth', 0.07, 880)
    else if (cls === 1) this.tone(660, 0.45, 'sine', 0.07, 220)
    else if (cls === 2) {
      this.tone(110, 0.5, 'square', 0.05, 90)
      this.tone(165, 0.5, 'triangle', 0.06)
    } else if (cls === 3) {
      this.noise(0.35, 0.08, 1800, 2)
      this.tone(440, 0.3, 'triangle', 0.05, 1320)
    } else this.tone(180, 0.6, 'sawtooth', 0.04, 140)
  }

  /** Predator Instinct: low heartbeat plus a rising shimmer */
  instinct(): void {
    if (!this.ctx) return
    this.tone(70, 0.18, 'sine', 0.12, 50)
    this.tone(70, 0.18, 'sine', 0.1, 50, 0.24)
    this.tone(500, 0.6, 'triangle', 0.035, 1500, 0.05)
  }

  /** an upgrade was taken */
  upgrade(): void {
    if (!this.ctx) return
    ;[0, 4, 7, 12].forEach((n, i) => this.tone(523 * Math.pow(2, n / 12), 0.25, 'sine', 0.06, undefined, i * 0.05))
  }

  /** a mutation fragment was collected */
  fragment(): void {
    if (!this.ctx) return
    this.tone(880, 0.3, 'sine', 0.06, 1760)
    this.tone(1320, 0.3, 'triangle', 0.04, undefined, 0.08)
  }

  /** a mutation was unleashed */
  mutate(kind: number): void {
    if (!this.ctx) return
    if (kind === 2) {
      this.noise(0.5, 0.14, 500, 0.8)
      this.tone(90, 0.6, 'sawtooth', 0.08, 40)
    } else if (kind === 1) {
      this.tone(196, 0.4, 'square', 0.05)
      this.tone(392, 0.4, 'triangle', 0.05)
    } else this.tone(330, 0.35, 'sine', 0.07, 1320)
  }

  /** portal jump */
  warp(): void {
    if (!this.ctx) return
    this.tone(220, 0.45, 'sine', 0.08, 1760)
    this.tone(1760, 0.45, 'sine', 0.05, 220, 0.12)
  }

  /** the Apex rises: a deep, slow roar */
  apex(): void {
    if (!this.ctx) return
    this.tone(48, 2.2, 'sawtooth', 0.06, 36)
    this.tone(72, 1.8, 'sine', 0.08, 50, 0.15)
    this.noise(2, 0.05, 140, 0.5)
  }

  /** a bite out of the Apex's tail */
  bite(): void {
    if (!this.ctx) return
    this.noise(0.12, 0.09, 900, 1.5)
    this.tone(140, 0.18, 'square', 0.05, 70)
  }

  /** a storm is forming */
  storm(): void {
    if (!this.ctx) return
    this.noise(1.6, 0.05, 220, 0.6)
    this.tone(55, 1.4, 'sine', 0.08, 45)
  }

  evolve(): void {
    if (!this.ctx) return
    const notes = [0, 7, 12, 16, 19, 24]
    notes.forEach((n, i) => this.tone(330 * Math.pow(2, n / 12), 0.5, 'triangle', 0.08, undefined, i * 0.07))
  }

  click(): void {
    this.ensure()
    this.tone(880, 0.05, 'square', 0.03)
  }

  boost(on: boolean): void {
    const c = this.ctx
    if (!c) return
    if (on && !this.boostGain) {
      const buf = c.createBuffer(1, c.sampleRate, c.sampleRate)
      const d = buf.getChannelData(0)
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
      const src = c.createBufferSource()
      src.buffer = buf
      src.loop = true
      const f = c.createBiquadFilter()
      f.type = 'bandpass'
      f.frequency.value = 700
      f.Q.value = 0.8
      const g = c.createGain() as SrcGain
      g.gain.setValueAtTime(0.0001, c.currentTime)
      g.gain.exponentialRampToValueAtTime(0.06, c.currentTime + 0.12)
      src.connect(f).connect(g).connect(this.sfx)
      src.start()
      g.src = src
      this.boostGain = g
    } else if (!on && this.boostGain) {
      const g = this.boostGain
      g.gain.cancelScheduledValues(c.currentTime)
      g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), c.currentTime)
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.15)
      g.src?.stop(c.currentTime + 0.2)
      this.boostGain = null
    }
  }

  /** Generative ambient pad: slow chord changes through a soft low-pass. */
  private startMusic(): void {
    const c = this.ctx
    if (!c || this.musicTimer !== null) return
    if (!this.musicFilter) {
      this.musicFilter = c.createBiquadFilter()
      this.musicFilter.type = 'lowpass'
      this.musicFilter.frequency.value = 900
      this.musicFilter.connect(this.musicGain)
    }
    const filter = this.musicFilter
    const chords = [[0, 3, 7, 10], [-4, 0, 3, 7], [-2, 2, 5, 9], [-5, -1, 2, 7]]
    let ci = 0
    const play = () => {
      const t = c.currentTime
      this.musicNodes = []
      for (const n of chords[ci % chords.length]) {
        for (const det of [-6, 6]) {
          const o = c.createOscillator()
          o.type = 'sawtooth'
          o.frequency.value = 110 * Math.pow(2, n / 12)
          o.detune.value = det
          const g = c.createGain()
          g.gain.setValueAtTime(0.0001, t)
          g.gain.exponentialRampToValueAtTime(0.018, t + 2.5)
          g.gain.setValueAtTime(0.018, t + 7)
          g.gain.exponentialRampToValueAtTime(0.0001, t + 10)
          o.connect(g).connect(filter)
          o.start(t)
          o.stop(t + 10.2)
          this.musicNodes.push(o)
        }
      }
      ci++
    }
    this.musicGain.gain.setTargetAtTime(0.5, c.currentTime, 2)
    play()
    this.musicTimer = window.setInterval(play, 8000)
  }

  private stopMusic(): void {
    if (this.musicTimer !== null) window.clearInterval(this.musicTimer)
    this.musicTimer = null
    if (this.ctx) this.musicGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.5)
  }
}
