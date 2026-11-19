import type { UserSettings } from '../game/client'

const KEY = 'ns.settings'
const PROFILE = 'ns.profile'

export const DEFAULT_SETTINGS: UserSettings = { quality: 2, showNames: true, minimap: true, volume: 0.6, music: true }

export function loadSettings(): UserSettings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return DEFAULT_SETTINGS
  }
}

export function saveSettings(s: UserSettings): void {
  localStorage.setItem(KEY, JSON.stringify(s))
}

export interface LocalProfile {
  name: string
  skin: number
  /** serpent class id (0-4) */
  cls: number
}

export function loadProfile(): LocalProfile {
  try {
    const p = JSON.parse(localStorage.getItem(PROFILE) ?? '{}')
    return {
      name: typeof p.name === 'string' ? p.name : '',
      skin: Number.isInteger(p.skin) ? p.skin : 0,
      cls: Number.isInteger(p.cls) && p.cls >= 0 && p.cls <= 4 ? p.cls : 0,
    }
  } catch {
    return { name: '', skin: 0, cls: 0 }
  }
}

export function saveProfile(p: LocalProfile): void {
  localStorage.setItem(PROFILE, JSON.stringify(p))
}

/** Same rules as the server: 1-16 printable chars, trimmed. */
export function cleanName(raw: string): string {
  const s = raw.replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, 16)
  return s || 'Serpent'
}
