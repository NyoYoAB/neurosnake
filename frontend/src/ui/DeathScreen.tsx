import { useEffect, useState } from 'react'
import type { DeathInfo } from '../game/client'
import type { Award } from '../game/net/api'
import { SKINS } from '../game/sim/skins'
import { stageFor } from '../game/sim/config'

interface Props {
  info: DeathInfo
  spectating: string | null
  onRespawn: () => void
  onSpectate: () => void
  onMenu: () => void
  /** rewards the server sent for this life */
  awards: Award[]
}

export function DeathScreen({ info, spectating, onRespawn, onSpectate, onMenu, awards }: Props) {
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
        {awards.length > 0 && (
          <ul className="awards" data-testid="awards" aria-live="polite">
            {awards.flatMap((a, i) => [
              ...a.achievements.map((x) => (
                <li key={`a${i}${x.key}`} className="award award-ach">
                  <span>Achievement</span>
                  {x.name}
                </li>
              )),
              ...a.missions.map((m, j) => (
                <li key={`m${i}${j}`} className="award award-mis">
                  <span>Mission +{m.reward} XP</span>
                  {m.title}
                </li>
              )),
              ...(a.skins ?? []).map((id) => (
                <li key={`s${i}${id}`} className="award award-skin">
                  <span>New skin</span>
                  {SKINS[id]?.name}
                </li>
              )),
              ...(a.levelUp
                ? [
                    <li key={`l${i}`} className="award award-lvl">
                      <span>Level up</span>
                      Level {a.level}
                    </li>,
                  ]
                : []),
            ])}
          </ul>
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
