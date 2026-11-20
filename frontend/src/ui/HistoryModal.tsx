import { useEffect, useState } from 'react'
import type { Profile } from '../game/net/api'

interface Props {
  progress: Profile
  account: string | null
  onClose: () => void
}

function ago(iso: string | null): string {
  if (!iso) return ''
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 90) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} days ago`
}

function hours(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return h > 0 ? `${h} h ${m} min` : `${m} min`
}

type Tab = 'overview' | 'missions' | 'achievements'

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Level, lifetime stats and the last online matches, all as measured by the server. */
export function HistoryModal({ progress: p, account, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('overview')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const pct = p.levelNeed > 0 ? Math.min(100, (100 * p.levelXp) / p.levelNeed) : 100
  return (
    <div className="modal-bg" onClick={onClose} data-testid="history">
      <div className="panel modal history" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Your progress">
        <h2>Your progress</h2>
        <div className="seg progress-tabs" role="tablist">
          {(
            [
              ['overview', 'Overview'],
              ['missions', `Missions ${p.missions.filter((m) => m.done).length}/${p.missions.length}`],
              ['achievements', `Achievements ${p.achievements.filter((a) => a.unlocked).length}/${p.achievements.length}`],
            ] as [Tab, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              className={tab === k ? 'on' : ''}
              onClick={() => setTab(k)}
              data-testid={`tab-${k}`}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'missions' && (
          <div data-testid="missions">
            {p.missions.map((m) => (
              <div key={m.key} className={'mission' + (m.done ? ' done' : '')} data-testid="mission" data-done={m.done}>
                <span>{m.title}</span>
                <span className="reward">{m.done ? 'Done' : `+${m.reward} XP`}</span>
                <span className="level-bar" aria-hidden>
                  <i style={{ width: `${(100 * m.progress) / m.goal}%` }} />
                </span>
                {!m.done && m.goal > 1 && (
                  <small>
                    {m.progress.toLocaleString()} / {m.goal.toLocaleString()}
                  </small>
                )}
              </div>
            ))}
            <p className="account-note">New missions in {hours(p.missionsReset)} (midnight UTC). Missions count online lives only.</p>
          </div>
        )}
        {tab === 'achievements' && (
          <div className="ach-grid" data-testid="achievements">
            {p.achievements.map((a) => (
              <div key={a.key} className={'ach ' + (a.unlocked ? 'on' : 'off')} data-testid="achievement" data-unlocked={a.unlocked}>
                <b>{a.name}</b>
                <small>{a.desc}</small>
              </div>
            ))}
          </div>
        )}
        {tab === 'overview' && (
          <>
            <div className="history-level">
              <div className="level-badge" data-testid="history-level">
                <small>Level</small>
                {p.level}
              </div>
              <div className="history-xp">
                <div
                  className="level-bar big"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={p.levelNeed || 1}
                  aria-valuenow={p.levelNeed ? p.levelXp : 1}
                  aria-label="Progress to next level"
                >
                  <i style={{ width: `${pct}%` }} />
                </div>
                <span>
                  {p.levelNeed > 0
                    ? `${p.levelXp.toLocaleString()} / ${p.levelNeed.toLocaleString()} XP to level ${p.level + 1}`
                    : 'Maximum level'}
                </span>
              </div>
            </div>
            <div className="death-grid history-stats">
              <div>
                <small>Online games</small>
                <b>{p.games.toLocaleString()}</b>
              </div>
              <div>
                <small>Total kills</small>
                <b>{p.totalKills.toLocaleString()}</b>
              </div>
              <div>
                <small>Best mass</small>
                <b>{p.bestMass.toLocaleString()}</b>
              </div>
            </div>
            <h3 className="history-title">Recent matches</h3>
            {p.recent.length === 0 ? (
              <p className="account-note">No online matches yet. XP is earned in Quick Play and private arenas.</p>
            ) : (
              <table className="history-table" data-testid="history-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Mode</th>
                    <th>Peak</th>
                    <th>Kills</th>
                    <th>Time</th>
                    <th>Rank</th>
                    <th>XP</th>
                  </tr>
                </thead>
                <tbody>
                  {p.recent.map((m, i) => (
                    <tr key={i}>
                      <td>{ago(m.at)}</td>
                      <td>{m.mode === 'quick' ? 'Quick' : 'Private'}</td>
                      <td>{m.maxMass.toLocaleString()}</td>
                      <td>{m.kills}</td>
                      <td>{clock(m.seconds)}</td>
                      <td>{m.bestRank > 900 ? '-' : `#${m.bestRank}`}</td>
                      <td className="xp">+{m.xp}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
        {!account && <p className="account-note">Playing as a guest: progress lives on this device. Sign in to keep it everywhere.</p>}
        <div className="account-actions">
          <button className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
