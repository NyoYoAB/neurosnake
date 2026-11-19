import { Texture } from 'pixi.js'

function canvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = c.height = size
  return [c, c.getContext('2d')!]
}

function radial(size: number, stops: [number, string][]): Texture {
  const [c, g] = canvas(size)
  const h = size / 2
  const grad = g.createRadialGradient(h, h, 0, h, h, h)
  for (const [o, col] of stops) grad.addColorStop(o, col)
  g.fillStyle = grad
  g.fillRect(0, 0, size, size)
  return Texture.from(c)
}

export interface TextureSet {
  glow: Texture
  scale: Texture
  head: Texture
  food: Texture
  spark: Texture
  ring: Texture
  spike: Texture
  dot: Texture
  hex: Texture
  eye: Texture
}

let cached: TextureSet | null = null

export function getTextures(): TextureSet {
  if (cached) return cached

  const glow = radial(128, [
    [0, 'rgba(255,255,255,0.9)'],
    [0.25, 'rgba(255,255,255,0.45)'],
    [0.6, 'rgba(255,255,255,0.1)'],
    [1, 'rgba(255,255,255,0)'],
  ])

  // a glossy scale: bright highlight up-left, white body, darker rim (tinted later)
  const scale = (() => {
    const [c, g] = canvas(128)
    const base = g.createRadialGradient(64, 64, 10, 64, 64, 62)
    base.addColorStop(0, '#ffffff')
    base.addColorStop(0.7, '#e6e6e6')
    base.addColorStop(0.92, '#9a9a9a')
    base.addColorStop(1, 'rgba(90,90,90,0)')
    g.fillStyle = base
    g.beginPath()
    g.arc(64, 64, 62, 0, Math.PI * 2)
    g.fill()
    const hi = g.createRadialGradient(44, 40, 2, 44, 40, 34)
    hi.addColorStop(0, 'rgba(255,255,255,0.95)')
    hi.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = hi
    g.beginPath()
    g.arc(64, 64, 60, 0, Math.PI * 2)
    g.fill()
    return Texture.from(c)
  })()

  // head: slightly elongated glossy shape pointing +x
  const head = (() => {
    const [c, g] = canvas(128)
    g.save()
    g.translate(64, 64)
    g.scale(1.12, 1)
    const base = g.createRadialGradient(-6, 0, 6, 0, 0, 56)
    base.addColorStop(0, '#ffffff')
    base.addColorStop(0.75, '#e8e8e8')
    base.addColorStop(1, '#8a8a8a')
    g.fillStyle = base
    g.beginPath()
    g.arc(0, 0, 54, 0, Math.PI * 2)
    g.fill()
    g.restore()
    const hi = g.createRadialGradient(70, 42, 2, 70, 42, 30)
    hi.addColorStop(0, 'rgba(255,255,255,0.9)')
    hi.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = hi
    g.fillRect(0, 0, 128, 128)
    return Texture.from(c)
  })()

  const food = radial(64, [
    [0, 'rgba(255,255,255,1)'],
    [0.18, 'rgba(255,255,255,0.95)'],
    [0.32, 'rgba(255,255,255,0.5)'],
    [0.6, 'rgba(255,255,255,0.12)'],
    [1, 'rgba(255,255,255,0)'],
  ])

  const spark = radial(32, [
    [0, 'rgba(255,255,255,1)'],
    [0.4, 'rgba(255,255,255,0.6)'],
    [1, 'rgba(255,255,255,0)'],
  ])

  const ring = (() => {
    const [c, g] = canvas(128)
    g.strokeStyle = 'white'
    g.lineWidth = 6
    g.shadowColor = 'white'
    g.shadowBlur = 10
    g.beginPath()
    g.arc(64, 64, 52, 0, Math.PI * 2)
    g.stroke()
    return Texture.from(c)
  })()

  const spike = (() => {
    const [c, g] = canvas(64)
    const grad = g.createLinearGradient(0, 32, 64, 32)
    grad.addColorStop(0, '#ffffff')
    grad.addColorStop(1, '#bdbdbd')
    g.fillStyle = grad
    g.beginPath()
    g.moveTo(4, 14)
    g.quadraticCurveTo(40, 26, 62, 32)
    g.quadraticCurveTo(40, 38, 4, 50)
    g.closePath()
    g.fill()
    return Texture.from(c)
  })()

  const dot = (() => {
    const [c, g] = canvas(32)
    g.fillStyle = 'white'
    g.beginPath()
    g.ellipse(16, 16, 13, 9, 0, 0, Math.PI * 2)
    g.fill()
    return Texture.from(c)
  })()

  const eye = (() => {
    const [c, g] = canvas(64)
    g.fillStyle = 'white'
    g.beginPath()
    g.arc(32, 32, 30, 0, Math.PI * 2)
    g.fill()
    return Texture.from(c)
  })()

  // subtle hexagonal floor tile
  const hex = (() => {
    const w = 168, hgt = Math.round(w * Math.sqrt(3) / 2) * 2
    const c = document.createElement('canvas')
    c.width = w
    c.height = hgt
    const g = c.getContext('2d')!
    g.strokeStyle = 'rgba(140,160,255,0.075)'
    g.lineWidth = 2
    const s = w / 3
    const hexPath = (cx: number, cy: number) => {
      g.beginPath()
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i
        const x = cx + Math.cos(a) * s, y = cy + Math.sin(a) * s
        if (i === 0) g.moveTo(x, y)
        else g.lineTo(x, y)
      }
      g.closePath()
      g.stroke()
    }
    const hh = hgt / 2
    for (const [cx, cy] of [[0, 0], [w, 0], [0, hgt], [w, hgt], [w / 2, hh]]) hexPath(cx, cy)
    g.fillStyle = 'rgba(160,180,255,0.07)'
    for (const [cx, cy] of [[0, 0], [w, 0], [0, hgt], [w, hgt], [w / 2, hh]]) {
      g.beginPath()
      g.arc(cx, cy, 2.5, 0, Math.PI * 2)
      g.fill()
    }
    return Texture.from(c)
  })()

  cached = { glow, scale, head, food, spark, ring, spike, dot, hex, eye }
  return cached
}
