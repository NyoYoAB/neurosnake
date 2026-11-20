import { useState } from 'react'
import { ARENA_CODE, type Profile } from '../game/net/api'
import { CLASSES, CLASS_COLORS } from '../game/sim/config'
import { SKINS, UNLOCKS } from '../game/sim/skins'
import { SeasonBoard } from './SeasonBoard'
import { SkinPreview } from './SkinPreview'
import { cleanName, type LocalProfile } from './prefs'

export interface ServerState {
  /** null while checking */
  online: boolean | null
  players: number
}

interface Props {
  profile: LocalProfile
  best: number
  server: ServerState
  initialCode: string
  busy: boolean
  error: string | null
  onSolo: (p: LocalProfile) => void
  onQuick: (p: LocalProfile) => void
  onCreate: (p: LocalProfile) => void
  onJoin: (p: LocalProfile, code: string) => void
  onSettings: () => void
  /** signed-in username, or null */
  account: string | null
  onAccount: () => void
  /** server-side progress (level, history), when known */
  progress: Profile | null
  onHistory: () => void
  /** skins this player may wear */
  owned: ReadonlySet<number>
  onFriends: () => void
  /** friend requests waiting for an answer */
  friendRequests: number
}

export function Menu({
  profile,
  best,
  server,
  initialCode,
  busy,
  error,
  onSolo,
  onQuick,
  onCreate,
  onJoin,
  onSettings,
  account,
  onAccount,
  progress,
  onHistory,
  owned,
  onFriends,
  friendRequests,
}: Props) {
  const [name, setName] = useState(profile.name)
  const [chosen, setSkin] = useState(profile.skin)
  // a skin chosen earlier may not be owned here (signed out, other device): wear the default instead
  const skin = owned.has(chosen) ? chosen : 0
  // a locked skin can be looked at, not worn
  const [peek, setPeek] = useState<number | null>(null)
  const shown = peek ?? skin
  const requirement = (id: number): string => {
    const u = UNLOCKS.find((x) => x.skin === id)
    if (!u) return ''
    if (u.level !== undefined) return `Reach level ${u.level}`
    const a = progress?.achievements.find((x) => x.key === u.achievement)
    return a ? `Achievement: ${a.name} (${a.desc.toLowerCase()})` : 'Earn an achievement online'
  }
  const [cls, setCls] = useState(profile.cls)
  const [code, setCode] = useState(initialCode)
  const p = (): LocalProfile => ({ name: cleanName(name), skin, cls })
  const online = server.online === true
  const codeOk = ARENA_CODE.test(code)

  const primary = () => (online ? onQuick(p()) : onSolo(p()))

  return (
    <div className="menu" data-testid="menu">
      <div className="menu-card">
        <header className="brand">
          <h1 className="logo">NEUROSNAKE</h1>
          <div className="tagline">Evolve or be eaten</div>
        </header>

        <section className="panel">
          <h2>Enter the arena</h2>
          <input
            className="field"
            data-testid="name-input"
            placeholder="Your serpent's name"
            maxLength={16}
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !busy && primary()}
            aria-label="Player name"
          />
          <button className="btn-play" data-testid="play-quick" onClick={() => onQuick(p())} disabled={!online || busy}>
            Quick Play
            <small>
              {server.online === null
                ? 'Checking the server…'
                : online
                  ? `Online arena · ${server.players} player${server.players === 1 ? '' : 's'} connected`
                  : 'Server offline: online play unavailable'}
            </small>
          </button>
          <button className="btn-play secondary" data-testid="play-solo" onClick={() => onSolo(p())} disabled={busy}>
            Solo Survival
            <small>Offline arena vs. 20 algorithmic rivals</small>
          </button>

          <div className="arena-box">
            <div className="arena-title">Private Arena</div>
            <div className="row">
              <button className="btn" data-testid="create-arena" onClick={() => onCreate(p())} disabled={!online || busy}>
                Create
              </button>
              <input
                className="field code"
                data-testid="arena-code"
                placeholder="CODE"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                onKeyDown={(e) => e.key === 'Enter' && codeOk && online && onJoin(p(), code)}
                aria-label="Arena code"
              />
              <button className="btn" data-testid="join-arena" onClick={() => onJoin(p(), code)} disabled={!online || !codeOk || busy}>
                Join
              </button>
            </div>
          </div>
          {error && (
            <div className="menu-error" role="alert" data-testid="menu-error">
              {error}
            </div>
          )}

          <div className="stats-mini">
            {progress && (
              <button
                className="level-chip"
                onClick={onHistory}
                data-testid="level-chip"
                aria-label={`Level ${progress.level}: open your progress and match history`}
              >
                <b>
                  Lv {progress.level}
                  <small className="chip-missions" data-testid="chip-missions">
                    {progress.missions.filter((x) => x.done).length}/{progress.missions.length}
                  </small>
                </b>
                <span className="level-bar" aria-hidden>
                  <i style={{ width: `${progress.levelNeed ? Math.min(100, (100 * progress.levelXp) / progress.levelNeed) : 100}%` }} />
                </span>
              </button>
            )}
            <div>
              <b data-testid="best-mass">{best.toLocaleString()}</b>Best mass
            </div>
            <div className="menu-actions">
              <button
                className="btn account-btn"
                onClick={onAccount}
                data-testid="account-btn"
                title={account ? 'Account' : 'Sign in to keep your progress across devices'}
              >
                {account ? <>@{account}</> : 'Sign in'}
              </button>
              <button
                className="btn friends-btn"
                onClick={onFriends}
                data-testid="friends-btn"
                aria-label={friendRequests ? `Friends, ${friendRequests} new requests` : 'Friends'}
              >
                Friends
                {friendRequests > 0 && <span className="badge">{friendRequests}</span>}
              </button>
              <button className="btn icon-btn" onClick={onSettings} data-testid="open-settings" aria-label="Settings" title="Settings">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
                </svg>
              </button>
            </div>
          </div>
        </section>

        <section className="panel">
          <h2>Choose your skin</h2>
          <SkinPreview skin={shown} big className="preview" />
          <div className="skin-name" data-testid="skin-name">
            {SKINS[shown].name}
            <span>{owned.has(shown) ? `${owned.size} / ${SKINS.length} owned` : requirement(shown)}</span>
          </div>
          <div className="skins" role="radiogroup" aria-label="Skin">
            {SKINS.map((s) => {
              const locked = !owned.has(s.id)
              return (
                <button
                  key={s.id}
                  className={'skin' + (s.id === skin ? ' on' : '') + (locked ? ' locked' : '') + (s.id === peek ? ' peek' : '')}
                  role="radio"
                  aria-checked={s.id === skin}
                  data-locked={locked}
                  aria-label={locked ? `${s.name} (locked: ${requirement(s.id)})` : s.name}
                  title={locked ? requirement(s.id) : s.name}
                  data-testid={`skin-${s.id}`}
                  onClick={() => {
                    if (locked) setPeek(s.id)
                    else {
                      setPeek(null)
                      setSkin(s.id)
                    }
                  }}
                >
                  <SkinPreview skin={s.id} />
                  {locked && (
                    <span className="lock" aria-hidden>
                      <svg viewBox="0 0 16 16" width="14" height="14">
                        <path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.6" />
                        <rect x="3.5" y="7" width="9" height="7" rx="1.5" fill="currentColor" />
                      </svg>
                    </span>
                  )}
                </button>
              )
            })}
          </div>
          <SeasonBoard online={online} refresh={progress} />
        </section>

        <section className="panel classes" aria-label="Class">
          <h2>Choose your class</h2>
          <div className="class-grid" role="radiogroup" aria-label="Class">
            {CLASSES.map((c) => {
              const col = '#' + CLASS_COLORS[c.id].toString(16).padStart(6, '0')
              return (
                <button
                  key={c.id}
                  className={'class-card' + (c.id === cls ? ' on' : '')}
                  style={{ ['--cc' as string]: col }}
                  role="radio"
                  aria-checked={c.id === cls}
                  data-testid={'class-' + c.key}
                  onClick={() => setCls(c.id)}
                >
                  <b>{c.name}</b>
                  <span className="ab">{c.ability}</span>
                  <small>{c.blurb}</small>
                  <span className="cd">{c.cooldown}s cooldown</span>
                </button>
              )
            })}
          </div>
        </section>

        <section className="howto">
          <div className="tip">
            <b>Steer</b>Move the mouse, use <span className="kbd">A</span> <span className="kbd">D</span> / arrows, or drag on touch
            screens.
          </div>
          <div className="tip">
            <b>Boost</b>Hold click, <span className="kbd">Space</span> or <span className="kbd">W</span>. Boosting burns mass and leaves a
            glowing trail.
          </div>
          <div className="tip">
            <b>Eliminate</b>Make rivals crash their head into your body. Their remains are a feast.
          </div>
          <div className="tip">
            <b>Ability</b>Press <span className="kbd">E</span>, <span className="kbd">Shift</span> or right-click (or tap the ability
            button) to unleash your class power. Grow through five evolution stages.
          </div>
        </section>

        <footer className="menu-footer">
          <span>Online matches run on an authoritative server. Bots are deterministic algorithms, never AI models.</span>
          <span>v0.2</span>
        </footer>
      </div>
    </div>
  )
}
