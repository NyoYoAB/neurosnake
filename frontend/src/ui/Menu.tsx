import { useState } from 'react'
import { SKINS } from '../game/sim/skins'
import { SkinPreview } from './SkinPreview'
import { cleanName, type LocalProfile } from './prefs'

interface Props {
  profile: LocalProfile
  best: number
  onPlay: (p: LocalProfile) => void
  onSettings: () => void
}

export function Menu({ profile, best, onPlay, onSettings }: Props) {
  const [name, setName] = useState(profile.name)
  const [skin, setSkin] = useState(profile.skin)
  const play = () => onPlay({ name: cleanName(name), skin })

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
            onKeyDown={(e) => e.key === 'Enter' && play()}
            aria-label="Player name"
          />
          <button className="btn-play" data-testid="play-solo" onClick={play}>
            Solo Survival
            <small>Offline arena vs. 20 algorithmic rivals</small>
          </button>
          <div className="stats-mini">
            <div>
              <b data-testid="best-mass">{best.toLocaleString()}</b>Personal best mass
            </div>
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn" onClick={onSettings} data-testid="open-settings">
              Settings
            </button>
          </div>
        </section>

        <section className="panel">
          <h2>Choose your skin</h2>
          <SkinPreview skin={skin} big className="preview" />
          <div className="skin-name">
            {SKINS[skin].name}
            <span>
              {skin + 1} / {SKINS.length}
            </span>
          </div>
          <div className="skins" role="radiogroup" aria-label="Skin">
            {SKINS.map((s) => (
              <button
                key={s.id}
                className={'skin' + (s.id === skin ? ' on' : '')}
                role="radio"
                aria-checked={s.id === skin}
                aria-label={s.name}
                onClick={() => setSkin(s.id)}
              >
                <SkinPreview skin={s.id} />
              </button>
            ))}
          </div>
        </section>

        <section className="howto">
          <div className="tip">
            <b>Steer</b>Move the mouse, use <span className="kbd">A</span> <span className="kbd">D</span> /
            arrows, or drag on touch screens.
          </div>
          <div className="tip">
            <b>Boost</b>Hold click, <span className="kbd">Space</span> or <span className="kbd">W</span>. Boosting
            burns mass and leaves a glowing trail.
          </div>
          <div className="tip">
            <b>Eliminate</b>Make rivals crash their head into your body. Their remains are a feast.
          </div>
          <div className="tip">
            <b>Evolve</b>Grow through Hatchling, Hunter, Predator, Titan and the legendary Leviathan.
          </div>
        </section>

        <footer className="menu-footer">
          <span>No accounts needed for Solo. All bots are deterministic algorithms.</span>
          <span>v0.1</span>
        </footer>
      </div>
    </div>
  )
}
