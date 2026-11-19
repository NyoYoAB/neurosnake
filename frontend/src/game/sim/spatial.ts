/** Uniform-grid spatial hash keyed by integer cell coordinates. */
export class SpatialHash<T> {
  private cells = new Map<number, T[]>()
  private used: T[][] = []
  constructor(readonly cell: number) {}

  key(cx: number, cy: number): number {
    return (cx + 2048) * 4096 + (cy + 2048)
  }

  clear(): void {
    for (const arr of this.used) arr.length = 0
    this.used.length = 0
  }

  insert(x: number, y: number, item: T): void {
    const k = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell))
    let arr = this.cells.get(k)
    if (!arr) {
      arr = []
      this.cells.set(k, arr)
    }
    if (arr.length === 0) this.used.push(arr)
    arr.push(item)
  }

  /** Calls fn for each item in cells overlapping the circle's bounding box. */
  query(x: number, y: number, r: number, fn: (item: T) => void): void {
    const c = this.cell
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c)
    const y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c)
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const arr = this.cells.get(this.key(cx, cy))
        if (arr) for (let i = 0; i < arr.length; i++) fn(arr[i])
      }
    }
  }
}

/** Grid of ids that supports removal (for food). */
export class IdGrid {
  private cells = new Map<number, Set<number>>()
  constructor(readonly cell: number) {}
  private key(x: number, y: number): number {
    return (Math.floor(x / this.cell) + 2048) * 4096 + (Math.floor(y / this.cell) + 2048)
  }
  add(id: number, x: number, y: number): void {
    const k = this.key(x, y)
    let s = this.cells.get(k)
    if (!s) this.cells.set(k, (s = new Set()))
    s.add(id)
  }
  remove(id: number, x: number, y: number): void {
    this.cells.get(this.key(x, y))?.delete(id)
  }
  query(x: number, y: number, r: number, fn: (id: number) => void): void {
    const c = this.cell
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c)
    const y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c)
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++) {
        const s = this.cells.get((cx + 2048) * 4096 + (cy + 2048))
        if (s) for (const id of s) fn(id)
      }
  }
}
