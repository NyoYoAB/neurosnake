import type { HudState } from '../game/client'
import { CLASS_COLORS } from '../game/sim/config'
import { SKINS } from '../game/sim/skins'

const hex = (c: number) => '#' + c.toString(16).padStart(6, '0')

interface HudProps {
  h: HudState
  onSettings: () => void
  onAbility: () => void
  onInstinct: () => void
  onPick: (i: number) => void
  onMutation: () => void
}

export function Hud({ h, onSettings, onAbility, onInstinct, onPick, onMutation }: HudProps) {
  const alive = h.mode === 'playing'
  return (
    <>
      {alive && (
        <div className="hud-stats" data-testid="hud" data-biome={h.biome}>
          <div className="hud-card">
            <div className="stage-badge">
              <div className="stage-num">{h.stage}</div>
              <div>
                <div className="stage-label" data-testid="stage-name">
                  {h.stageName}
                </div>
                <div className="stage-next">{h.nextStage ? `Next: ${h.nextStage}` : 'Apex form reached'}</div>
              </div>
            </div>
            <div className="bar" style={{ marginTop: 10 }}>
              <i style={{ width: `${Math.max(2, Math.min(100, h.stageProgress * 100))}%` }} />
            </div>
          </div>
          <div className="hud-nums">
            <div className="hud-num">
              <small>Mass</small>
              <b data-testid="hud-mass">{h.mass}</b>
            </div>
            <div className="hud-num">
              <small>Kills</small>
              <b data-testid="hud-kills">{h.kills}</b>
            </div>
            <div className="hud-num">
              <small>Rank</small>
              <b data-testid="hud-rank">
                {h.rank}
                <span style={{ fontSize: 11, color: 'var(--muted)' }}>/{h.total}</span>
              </b>
            </div>
          </div>
        </div>
      )}

      {h.mode !== 'menu' && (
        <aside className="hud-card leaderboard" data-testid="leaderboard">
          <h3>
            <span>Leaderboard</span>
            <span>Best {h.best}</span>
          </h3>
          <ol>
            {h.leaderboard.map((e) => (
              <li key={e.id} className={e.me ? 'me' : ''}>
                <span className="dot" style={{ background: hex((SKINS[e.skin] ?? SKINS[0]).glow) }} />
                <span className="nm">{e.name}</span>
                <span className="ms">{e.mass}</span>
              </li>
            ))}
          </ol>
          {alive && h.rank > 10 && (
            <div className="myrank">
              <span>You</span>
              <span>
                #{h.rank} · {h.mass}
              </span>
            </div>
          )}
        </aside>
      )}

      {h.mode !== 'menu' && (
        <button className="btn hud-btn" aria-label="Settings" onClick={onSettings}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
          </svg>
        </button>
      )}

      <div className="feed" aria-live="polite" data-testid="feed">
        {h.feed.map((f) => (
          <div key={f.id} className={f.text.startsWith('You') ? 'mine' : ''}>
            {f.text}
          </div>
        ))}
      </div>

      {h.banner && alive && (
        <div className="banner" key={h.banner.t}>
          <b>{h.banner.text}</b>
          <span>{h.banner.sub}</span>
        </div>
      )}

      {alive && (
        <div className="hint">
          <span>
            <span className="kbd">Mouse</span> steer
          </span>
          <span>
            <span className="kbd">Click</span>/<span className="kbd">Space</span> boost
          </span>
          <span>
            <span className="kbd">E</span>/<span className="kbd">Shift</span> ability
          </span>
          <span>
            <span className="kbd">R</span> instinct
          </span>
        </div>
      )}
      {alive && (
        <button
          className={'ability-btn' + (h.ability.ready >= 1 ? ' ready' : '') + (h.ability.active ? ' active' : '')}
          style={{ ['--cc' as string]: hex(CLASS_COLORS[h.ability.cls]), ['--p' as string]: String(h.ability.ready) }}
          data-testid="ability-btn"
          aria-label={h.ability.ability + ' (' + h.ability.name + ' ability)'}
          onPointerDown={(e) => {
            e.stopPropagation()
            e.preventDefault()
            onAbility()
          }}
        >
          <span className="ring" />
          <b>{h.ability.ready >= 1 || h.ability.active ? h.ability.ability : h.ability.seconds + 's'}</b>
          <small>{h.ability.name}</small>
        </button>
      )}
      {alive && (
        <button
          className={'instinct-btn' + (h.instinct.ready >= 1 ? ' ready' : '') + (h.instinct.active ? ' active' : '')}
          style={{ ['--p' as string]: String(h.instinct.ready) }}
          data-testid="instinct-btn"
          aria-label="Predator Instinct"
          onPointerDown={(e) => {
            e.stopPropagation()
            e.preventDefault()
            onInstinct()
          }}
        >
          <span className="ring" />
          <b>{h.instinct.ready >= 1 || h.instinct.active ? 'Instinct' : h.instinct.seconds + 's'}</b>
        </button>
      )}
      {alive && h.mutation && (
        <button
          className="mutation-btn"
          style={{ ['--p' as string]: String(h.mutation.ready) }}
          data-testid="mutation-btn"
          title={h.mutation.desc}
          aria-label={'Unleash ' + h.mutation.name}
          onPointerDown={(e) => {
            e.stopPropagation()
            e.preventDefault()
            onMutation()
          }}
        >
          <span className="ring" />
          <b>{h.mutation.name}</b>
          <small>
            <span className="kbd">F</span> {h.mutation.seconds}s
          </small>
        </button>
      )}
      {alive && h.mutating && (
        <div className="mutating" data-testid="mutating">
          {h.mutating}
        </div>
      )}
      {h.apex && (
        <div className="apex-bar" data-testid="apex-bar" role="status" aria-label={`${h.apex.name}: ${Math.round(h.apex.left * 100)}% left`}>
          <div className="apex-name">
            {h.apex.name} <span>{h.apex.seconds}s</span>
          </div>
          <div className="apex-track">
            <div className="apex-fill" style={{ width: `${Math.max(0, Math.min(1, h.apex.left)) * 100}%` }} />
            <div className="apex-mark" style={{ left: `${h.apex.slain * 100}%` }} />
          </div>
        </div>
      )}
      {alive && h.inStorm && (
        <div className="storm-warn" data-testid="storm-warn" role="status">
          Energy storm: draining mass
        </div>
      )}
      {alive && h.offer.length > 0 && (
        <div className="evo-offer" data-testid="evo-offer" role="dialog" aria-label="Choose an evolution">
          <div className="evo-title">Choose an evolution</div>
          <div className="evo-cards">
            {h.offer.map((o, i) => (
              <button
                key={o.id}
                className="evo-card"
                data-testid={'evo-' + o.key}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  onPick(i)
                }}
              >
                <span className="kbd">{i + 1}</span>
                <b>{o.name}</b>
                <small>{o.desc}</small>
                <span className="lvl">
                  {Array.from({ length: o.max }, (_, j) => (
                    <i key={j} className={j < o.level ? 'on' : j === o.level ? 'next' : ''} />
                  ))}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      {alive && h.ups.length > 0 && (
        <div className="evo-owned" data-testid="evo-owned">
          {h.ups.map((u) => (
            <span key={u.id} title={u.name}>
              {u.name}
              {u.level > 1 && <b>×{u.level}</b>}
            </span>
          ))}
        </div>
      )}
      {h.mode !== 'menu' && <div className="fps" data-testid="fps">{h.fps} FPS</div>}
    </>
  )
}
