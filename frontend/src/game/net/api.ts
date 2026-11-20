/**
 * HTTP side of the game server. The base URL is the page origin (the dev server proxies /api and /ws),
 * or VITE_SERVER_URL when the client is packaged separately (iOS app, static hosting).
 */
const RAW_BASE = (import.meta.env.VITE_SERVER_URL as string | undefined)?.replace(/\/$/, '') ?? ''

export function httpBase(): string {
  return RAW_BASE || location.origin
}

export function wsUrl(): string {
  return httpBase().replace(/^http/, 'ws') + '/ws'
}

const TOKEN_KEY = 'ns.token'
/** signed-in username, kept for display while offline (the token is what proves it) */
const ACCOUNT_KEY = 'ns.account'

async function call<T>(path: string, init: RequestInit = {}, timeoutMs = 6000): Promise<T> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(httpBase() + path, { ...init, signal: ctl.signal })
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const body = (await res.json()) as { detail?: unknown }
        if (typeof body.detail === 'string') detail = body.detail
      } catch {
        // non-JSON error body
      }
      throw new ApiError(res.status, detail)
    }
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface Health {
  ok: boolean
  version: string
  protocol: number
  rooms: number
  players: number
}

export function health(): Promise<Health> {
  return call<Health>('/api/health', {}, 3000)
}

/** Anonymous guest identity (no personal data); refreshed when a stored token is still valid. */
export async function guestToken(name: string): Promise<string> {
  const stored = localStorage.getItem(TOKEN_KEY)
  const r = await call<{ token: string; guestId: string }>('/api/guest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, token: stored }),
  })
  localStorage.setItem(TOKEN_KEY, r.token)
  return r.token
}

export function storedToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export async function createArena(name: string): Promise<{ code: string; maxPlayers: number }> {
  const token = await guestToken(name)
  return call('/api/rooms', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
}

export function arenaInfo(code: string): Promise<{ code: string; players: number; maxPlayers: number }> {
  return call(`/api/rooms/${encodeURIComponent(code)}`)
}

export interface TopEntry {
  name: string
  mass: number
  kills: number
}

export type Period = 'season' | 'last' | 'day' | 'week' | 'all'

export interface SeasonInfo {
  number: number
  name: string
  start: string
  end: string
  endsIn: number
}

export interface Board {
  period: Period
  /** the season shown (season and last periods) */
  season: SeasonInfo | null
  entries: TopEntry[]
  /** your own best and place on this board, when signed in with a run in the period */
  you: { rank: number; mass: number } | null
}

/** Quick Play leaderboard; sends the stored token (when there is one) to get your own place too. */
export function topScores(period: Period): Promise<Board> {
  const token = storedToken()
  return call(`/api/leaderboard?period=${period}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {})
}

export interface Mission {
  key: string
  title: string
  progress: number
  goal: number
  reward: number
  done: boolean
}

export interface AchievementState {
  key: string
  name: string
  desc: string
  unlocked: boolean
  at: string | null
}

/** Rewards the server decided after a life: completed missions, new achievements, level-ups. */
export interface Award {
  missions: { title: string; reward: number }[]
  achievements: { key: string; name: string }[]
  level: number
  levelUp: boolean
  /** skins unlocked by this life */
  skins: number[]
}

export interface Profile {
  name: string | null
  games: number
  totalKills: number
  bestMass: number
  xp: number
  level: number
  /** XP earned inside the current level, and how much the level spans (0 at the level cap) */
  levelXp: number
  levelNeed: number
  recent: { mode: string; maxMass: number; kills: number; seconds: number; bestRank: number; xp: number; at: string | null }[]
  /** today's three missions (UTC day) and seconds until they renew */
  missions: Mission[]
  missionsReset: number
  achievements: AchievementState[]
  /** skin ids this player may wear (decided by the server) */
  skins: number[]
  /** username when this identity has an account */
  account: string | null
}

export async function myProfile(): Promise<Profile | null> {
  const token = storedToken()
  if (!token) return null
  return call('/api/me', { headers: { Authorization: `Bearer ${token}` } })
}

export const ARENA_CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/

// ---------------- accounts ----------------
interface AccountReply {
  username: string
  guestId: string
  token: string
}

function json(body: unknown, token?: string | null): RequestInit {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  return { method: 'POST', headers, body: JSON.stringify(body) }
}

function signedIn(r: AccountReply): AccountReply {
  localStorage.setItem(TOKEN_KEY, r.token)
  localStorage.setItem(ACCOUNT_KEY, r.username)
  return r
}

export function storedAccount(): string | null {
  return localStorage.getItem(ACCOUNT_KEY)
}

/** Turns the current guest identity (created first if needed) into an account, keeping its stats. */
export async function register(name: string, username: string, password: string): Promise<AccountReply> {
  const token = await guestToken(name)
  return signedIn(await call<AccountReply>('/api/account/register', json({ username, password }, token), 15000))
}

/** Signs in: this device switches to the account's identity. */
export async function login(username: string, password: string): Promise<AccountReply> {
  return signedIn(await call<AccountReply>('/api/account/login', json({ username, password }), 15000))
}

/** Changes the password; every other session is signed out. */
export async function changePassword(current: string, next: string): Promise<void> {
  const r = await call<{ token: string }>('/api/account/password', json({ current, new: next }, storedToken()), 15000)
  localStorage.setItem(TOKEN_KEY, r.token)
}

/** Forgets the session on this device; the next online game starts a fresh guest. */
export function logout(): void {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(ACCOUNT_KEY)
}

/** Keeps the stored username in step with the server (e.g. signed out elsewhere after a password change). */
export function syncAccount(account: string | null): void {
  if (account) localStorage.setItem(ACCOUNT_KEY, account)
  else localStorage.removeItem(ACCOUNT_KEY)
}

// ---------------- cosmetics ----------------
const SKINS_KEY = 'ns.skins'

/** Last known owned skins, so solo play offline shows what the player earned online. */
export function cachedSkins(): number[] {
  try {
    const v = JSON.parse(localStorage.getItem(SKINS_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : []
  } catch {
    return []
  }
}

export function cacheSkins(ids: number[]): void {
  localStorage.setItem(SKINS_KEY, JSON.stringify(ids))
}

// ---------------- friends (accounts only) ----------------
export interface Presence {
  mode: 'quick' | 'private'
  code: string
}

export interface FriendEntry {
  username: string
  level: number
  /** where an accepted friend is playing right now (null when offline) */
  presence?: Presence | null
}

export interface FriendLists {
  friends: FriendEntry[]
  incoming: FriendEntry[]
  outgoing: FriendEntry[]
}

function authed(): Record<string, string> {
  const token = storedToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export function friendsList(): Promise<FriendLists> {
  return call('/api/friends', { headers: authed() })
}

/** 'sent', or 'accepted' when they had already asked you. */
export async function friendRequest(username: string): Promise<'sent' | 'accepted'> {
  return (await call<{ result: 'sent' | 'accepted' }>('/api/friends/request', json({ username }, storedToken()))).result
}

export async function friendAccept(username: string): Promise<void> {
  await call('/api/friends/accept', json({ username }, storedToken()))
}

/** Unfriend, decline or cancel. */
export async function friendRemove(username: string): Promise<void> {
  await call('/api/friends/remove', json({ username }, storedToken()))
}
