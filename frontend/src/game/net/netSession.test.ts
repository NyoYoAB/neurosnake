import { afterEach, describe, expect, it, vi } from 'vitest'
import { NetSession } from './netSession'

class FakeSocket {
  static readonly OPEN = 1
  static instances: FakeSocket[] = []

  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null

  constructor(_url: string) {
    FakeSocket.instances.push(this)
  }

  send(_message: string): void {}
  close(): void {
    this.readyState = 3
  }

  welcome(): void {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
    this.onmessage?.({ data: JSON.stringify({ t: 'welcome', room: 'ABCDEF', mode: 'quick' }) })
  }

  drop(): void {
    this.readyState = 3
    this.onclose?.({ code: 1006 })
  }
}

function mockConnection(): void {
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
  })
  vi.stubGlobal('location', { origin: 'http://localhost:5420' })
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ token: 'signed-token', guestId: '0123456789abcdef' }),
  })))
}

function session(): NetSession {
  return new NetSession({ mode: 'quick', name: 'Player', skin: 0, cls: 0, view: () => ({ vw: 800, vh: 600 }) })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  FakeSocket.instances = []
})

describe('NetSession connection lifecycle', () => {
  it('does not reconnect after the player leaves during a retry delay', async () => {
    vi.useFakeTimers()
    mockConnection()
    vi.stubGlobal('WebSocket', FakeSocket)
    const net = session()

    await net.connect()
    expect(FakeSocket.instances).toHaveLength(1)
    FakeSocket.instances[0].welcome()
    expect(net.status).toBe('live')

    FakeSocket.instances[0].drop()
    expect(net.status).toBe('reconnecting')
    net.close()
    await vi.advanceTimersByTimeAsync(6000)

    expect(FakeSocket.instances).toHaveLength(1)
    expect(net.status).toBe('closed')
  })

  it('reports a failed WebSocket constructor instead of rejecting connect()', async () => {
    mockConnection()
    vi.stubGlobal('WebSocket', class {
      constructor() {
        throw new Error('unavailable')
      }
    })
    const net = session()

    await expect(net.connect()).resolves.toBeUndefined()
    expect(net.status).toBe('closed')
    expect(net.error).toContain('unavailable')
  })
})
