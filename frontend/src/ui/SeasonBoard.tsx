import { useEffect, useState } from 'react'
import { topScores, type Board, type Period } from '../game/net/api'

const TABS: [Period, string][] = [
  ['season', 'Season'],
  ['week', 'Week'],
  ['all', 'All time'],
  ['last', 'Last season'],
]

function left(seconds: number): string {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  return d > 0 ? `${d}d ${h}h left` : `${h}h ${Math.floor((seconds % 3600) / 60)}m left`
}

/** Quick Play leaderboard by period, with the current season's countdown and your own place. */
export function SeasonBoard({ online, refresh }: { online: boolean; refresh: unknown }) {
  const [period, setPeriod] = useState<Period>('season')
  const [board, setBoard] = useState<Board | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!online) return
    let alive = true
    topScores(period)
      .then((b) => {
        if (!alive) return
        setBoard(b)
        setFailed(false)
      })
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [online, period, refresh])

  if (!online) return null
  const b = board?.period === period ? board : null
  return (
    <div className="season-board" data-testid="season-board">
      <h2 style={{ marginTop: 18 }}>
        Leaderboard
        {b?.season && (
          <span className="season-name" data-testid="season-name">
            {b.season.name}
            {period === 'season' && <small> · {left(b.season.endsIn)}</small>}
          </span>
        )}
      </h2>
      <div className="seg board-tabs" role="tablist" aria-label="Leaderboard period">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={period === k} className={period === k ? 'on' : ''} onClick={() => setPeriod(k)} data-testid={`board-${k}`}>
            {label}
          </button>
        ))}
      </div>
      {failed && !b ? (
        <p className="account-note">The leaderboard could not be loaded.</p>
      ) : !b ? (
        <p className="account-note">Loading…</p>
      ) : b.entries.length === 0 ? (
        <p className="account-note" data-testid="board-empty">
          {period === 'last' ? (b.season ? 'Nobody played last season.' : 'This is the first season.') : 'No Quick Play runs yet. Be the first.'}
        </p>
      ) : (
        <ol className="board-list" data-testid="board-list">
          {b.entries.slice(0, 8).map((t, i) => (
            <li key={i}>
              <span className="nm">{t.name}</span>
              <span className="ms">{t.mass.toLocaleString()}</span>
            </li>
          ))}
        </ol>
      )}
      {b?.you && (
        <div className="board-you" data-testid="board-you">
          <span>You</span>
          <b>#{b.you.rank}</b>
          <span className="ms">{b.you.mass.toLocaleString()}</span>
        </div>
      )}
    </div>
  )
}
