import { useEffect, useState } from 'react'
import type { GameClient } from '../game/client'

/** On-screen boost button and a floating joystick indicator for touch devices. */
export function TouchControls({ client }: { client: GameClient }) {
  const [boost, setBoost] = useState(false)
  const [stick, setStick] = useState({ active: false, ox: 0, oy: 0, x: 0, y: 0 })
  const [touch, setTouch] = useState(() => matchMedia('(pointer: coarse)').matches)

  useEffect(() => {
    let raf = 0
    const loop = () => {
      const inp = client.input
      if (inp) {
        if (inp.touchActive) setTouch(true)
        const s = inp.stick
        setStick((p) => (p.active === s.active && p.x === s.x && p.y === s.y ? p : { ...s }))
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [client])

  if (!touch) return null
  const press = (on: boolean) => {
    setBoost(on)
    client.setTouchBoost(on)
  }
  const dx = stick.x - stick.ox
  const dy = stick.y - stick.oy
  const d = Math.min(40, Math.hypot(dx, dy))
  const a = Math.atan2(dy, dx)
  return (
    <>
      {stick.active && (
        <div className="stick" style={{ left: stick.ox, top: stick.oy }}>
          <i style={{ transform: `translate(${Math.cos(a) * d}px, ${Math.sin(a) * d}px)` }} />
        </div>
      )}
      <button
        className={'touch-boost' + (boost ? ' on' : '')}
        onPointerDown={(e) => {
          e.stopPropagation()
          press(true)
        }}
        onPointerUp={() => press(false)}
        onPointerCancel={() => press(false)}
        onPointerLeave={() => press(false)}
        aria-label="Boost"
      >
        BOOST
      </button>
    </>
  )
}
