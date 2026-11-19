import { useEffect, useRef } from 'react'
import { SKINS } from '../game/sim/skins'

const hex = (c: number) => '#' + c.toString(16).padStart(6, '0')

function draw(g: CanvasRenderingContext2D, w: number, h: number, skinId: number, t: number, big: boolean) {
  const skin = SKINS[skinId] ?? SKINS[0]
  g.clearRect(0, 0, w, h)
  const n = big ? 34 : 14
  const r = big ? 15 : 9
  const pts: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1)
    const x = w * 0.86 - u * w * 0.72
    const y = h / 2 + Math.sin(u * 5 - t * 2.4) * h * (big ? 0.2 : 0.18) * (0.4 + u * 0.6)
    pts.push([x, y])
  }
  g.globalCompositeOperation = 'lighter'
  for (let i = n - 1; i >= 0; i -= 2) {
    const [x, y] = pts[i]
    const gr = g.createRadialGradient(x, y, 0, x, y, r * 3)
    gr.addColorStop(0, hex(skin.glow) + '40')
    gr.addColorStop(1, hex(skin.glow) + '00')
    g.fillStyle = gr
    g.fillRect(x - r * 3, y - r * 3, r * 6, r * 6)
  }
  g.globalCompositeOperation = 'source-over'
  const band = big ? 3 : 2
  for (let i = n - 1; i >= 0; i--) {
    const [x, y] = pts[i]
    const u = i / (n - 1)
    const rr = r * (u < 0.6 ? 1 : 1 - (u - 0.6) * 1.3) * (i === 0 ? 1.15 : 1)
    const col = hex(skin.colors[Math.floor(i / band) % skin.colors.length])
    const gr = g.createRadialGradient(x - rr * 0.35, y - rr * 0.4, rr * 0.1, x, y, rr)
    gr.addColorStop(0, '#ffffff')
    gr.addColorStop(0.35, col)
    gr.addColorStop(1, col + '99')
    g.fillStyle = gr
    g.beginPath()
    g.arc(x, y, rr, 0, Math.PI * 2)
    g.fill()
  }
  const [hx, hy] = pts[0]
  const [nx, ny] = pts[1]
  const a = Math.atan2(hy - ny, hx - nx)
  for (const side of [-1, 1]) {
    const ex = hx + Math.cos(a + side * 0.62) * r * 0.62
    const ey = hy + Math.sin(a + side * 0.62) * r * 0.62
    g.fillStyle = '#fff'
    g.beginPath()
    g.arc(ex, ey, r * 0.38, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = hex(skin.eye)
    g.beginPath()
    g.arc(ex + Math.cos(a) * r * 0.14, ey + Math.sin(a) * r * 0.14, r * 0.22, 0, Math.PI * 2)
    g.fill()
  }
}

export function SkinPreview({ skin, big = false, className }: { skin: number; big?: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = c.clientWidth || 100, h = c.clientHeight || 100
    c.width = w * dpr
    c.height = h * dpr
    const g = c.getContext('2d')!
    g.scale(dpr, dpr)
    if (!big) {
      draw(g, w, h, skin, 0.6, false)
      return
    }
    let raf = 0
    const loop = (ms: number) => {
      draw(g, w, h, skin, ms / 1000, true)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [skin, big])
  return <canvas ref={ref} className={className} aria-hidden="true" />
}
