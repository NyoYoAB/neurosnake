/**
 * Unified controls: mouse (aim + hold to boost), keyboard (A/D or arrows to
 * steer, W/Space/Up to boost) and touch (virtual stick + boost button).
 */
export class Input {
  targetAngle = 0
  boost = false
  /** latest pointer angle relative to screen centre, for eye-tracking */
  lookAngle: number | null = null
  touchActive = false
  stick = { active: false, ox: 0, oy: 0, x: 0, y: 0 }
  private keys = new Set<string>()
  private mouseBoost = false
  private touchBoost = false
  private usingKeys = false
  private stickId: number | null = null
  onKey: ((code: string) => void) | null = null

  constructor(private el: HTMLElement) {
    el.addEventListener('pointermove', this.move)
    el.addEventListener('pointerdown', this.down)
    el.addEventListener('contextmenu', this.noMenu)
    window.addEventListener('pointerup', this.up)
    window.addEventListener('pointercancel', this.up)
    window.addEventListener('keydown', this.keydown)
    window.addEventListener('keyup', this.keyup)
    window.addEventListener('blur', this.blur)
  }

  private noMenu = (e: Event) => e.preventDefault()

  private blur = () => {
    this.keys.clear()
    this.mouseBoost = false
    this.touchBoost = false
  }

  private move = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      if (e.pointerId === this.stickId) {
        this.stick.x = e.clientX
        this.stick.y = e.clientY
        const dx = e.clientX - this.stick.ox, dy = e.clientY - this.stick.oy
        if (dx * dx + dy * dy > 64) {
          this.targetAngle = Math.atan2(dy, dx)
          this.lookAngle = this.targetAngle
        }
      }
      return
    }
    const r = this.el.getBoundingClientRect()
    const a = Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2)
    this.lookAngle = a
    if (!this.usingKeys || Math.abs(e.movementX) + Math.abs(e.movementY) > 2) {
      this.usingKeys = false
      this.targetAngle = a
    }
  }

  private down = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      this.touchActive = true
      if (this.stickId === null) {
        this.stickId = e.pointerId
        this.stick = { active: true, ox: e.clientX, oy: e.clientY, x: e.clientX, y: e.clientY }
      }
      return
    }
    if (e.button === 2) this.abilityLatch = true
    else if (e.button === 0) this.mouseBoost = true
  }

  private up = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      if (e.pointerId === this.stickId) {
        this.stickId = null
        this.stick.active = false
      }
      return
    }
    this.mouseBoost = false
  }

  private abilityLatch = false
  private mutationLatch = false

  /** true once per press of the mutation key / button */
  consumeMutation(): boolean {
    const v = this.mutationLatch
    this.mutationLatch = false
    return v
  }

  triggerMutation(): void {
    this.mutationLatch = true
  }

  /** true once per press of the ability key / button */
  consumeAbility(): boolean {
    const v = this.abilityLatch
    this.abilityLatch = false
    return v
  }

  triggerAbility(): void {
    this.abilityLatch = true
  }

  setTouchBoost(on: boolean): void {
    this.touchBoost = on
  }

  private keydown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return
    this.keys.add(e.code)
    if (!e.repeat && ['KeyE', 'KeyQ', 'ShiftLeft', 'ShiftRight'].includes(e.code)) this.abilityLatch = true
    if (!e.repeat && e.code === 'KeyF') this.mutationLatch = true
    if (['ArrowLeft', 'ArrowRight', 'KeyA', 'KeyD'].includes(e.code)) this.usingKeys = true
    if (e.code === 'Space') e.preventDefault()
    this.onKey?.(e.code)
  }

  private keyup = (e: KeyboardEvent) => {
    this.keys.delete(e.code)
  }

  /** Called once per simulation tick with the current heading of the controlled snake. */
  sample(currentAngle: number): void {
    const left = this.keys.has('ArrowLeft') || this.keys.has('KeyA')
    const right = this.keys.has('ArrowRight') || this.keys.has('KeyD')
    if (this.usingKeys) {
      this.targetAngle = left !== right ? currentAngle + (left ? -1 : 1) * 1.2 : currentAngle
      this.lookAngle = this.targetAngle
    }
    this.boost =
      this.mouseBoost || this.touchBoost ||
      this.keys.has('Space') || this.keys.has('KeyW') || this.keys.has('ArrowUp')
  }

  dispose(): void {
    this.el.removeEventListener('pointermove', this.move)
    this.el.removeEventListener('pointerdown', this.down)
    this.el.removeEventListener('contextmenu', this.noMenu)
    window.removeEventListener('pointerup', this.up)
    window.removeEventListener('pointercancel', this.up)
    window.removeEventListener('keydown', this.keydown)
    window.removeEventListener('keyup', this.keyup)
    window.removeEventListener('blur', this.blur)
  }
}
