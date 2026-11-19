import { useEffect, useState } from 'react'
import type { DeathInfo } from '../game/client'
import { stageFor } from '../game/sim/config'

interface Props {
  info: DeathInfo
  spectating: string | null
  onRespawn: () => void
  onSpectate: () => void
  onMenu: () => void
}

export function DeathScreen({ info, spectating, onRespawn, onSpectate, onMenu }: Props) {
  const [watching, setWatching] = useState(false)
  useEffect(() => setWatching(false), [info])

  if (watching) {
    return (
      <div className="death spectating" data-testid="spectate">
        <div className="hud-card spectate-bar">
          <span>
            Spectating <b>{spectating ?? 'the arena'}</b>
          </span>
          <button className="btn primary" onClick={onRespawn}>
            Respawn
          </button>
          <button className="btn" onClick={() => setWatching(false)}>
            Results
          </button>
        </div>
      </div>
    )
  }

  const how =
    info.cause === 'wall' ? (
      <>You struck the edge of the arena</>
    ) : info.cause === 'left' ? (
      <>Your connection timed out</>
    ) : info.cause === 'pillar' ? (
      <>You shattered against a crystal pillar</>
    ) : info.cause === 'lava' ? (
      <>You were consumed by lava</>
    ) : info.killerName ? (
      <>
        Devoured by <b>{info.killerName}</b>
        {info.cause === 'head' ? ' in a head-on clash' : ''}
      </>
    ) : (
      <>You were eliminated</>
    )

  const m = Math.floor(info.seconds / 60)
  const s = info.seconds % 60
  return (
    <div className="death" data-testid="death-screen">
      <div className="panel">
        <h1>{info.cause === 'wall' || info.cause === 'pillar' ? 'SHATTERED' : info.cause === 'lava' ? 'BURNED' : info.cause === 'left' ? 'DISCONNECTED' : 'EATEN'}</h1>
        <p className="by">{how}</p>
        {info.newBest && <div className="newbest">NEW PERSONAL BEST</div>}
        {info.xp !== null && (
          <div className="xp-gain" data-testid="death-xp">
            +{info.xp} XP
          </div>
        )}
        <div className="death-grid">
          <div>
            <small>Peak mass</small>
            <b data-testid="death-mass">{info.maxMass}</b>
          </div>
          <div>
            <small>Kills</small>
            <b>{info.kills}</b>
          </div>
          <div>
            <small>Best rank</small>
            <b>#{info.bestRank > 900 ? '-' : info.bestRank}</b>
          </div>
          <div>
            <small>Survived</small>
            <b>
              {m}:{String(s).padStart(2, '0')}
            </b>
          </div>
          <div>
            <small>Final mass</small>
            <b>{info.finalMass}</b>
          </div>
          <div>
            <small>Peak stage</small>
            <b>{stageFor(info.maxMass)}</b>
          </div>
        </div>
        <button className="btn-play" data-testid="respawn" onClick={onRespawn} autoFocus>
          Respawn
          <small>Press Enter</small>
        </button>
        <div className="row" style={{ marginTop: 12, justifyContent: 'center' }}>
          <button
            className="btn"
            data-testid="spectate-btn"
            onClick={() => {
              onSpectate()
              setWatching(true)
            }}
          >
            Spectate
          </button>
          <button className="btn" data-testid="to-menu" onClick={onMenu}>
            Main menu
          </button>
        </div>
      </div>
    </div>
  )
}
