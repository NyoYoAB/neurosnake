import type { UserSettings } from '../game/client'

interface Props {
  value: UserSettings
  onChange: (s: UserSettings) => void
  onClose: () => void
}

function Toggle({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return <button className={'toggle' + (on ? ' on' : '')} aria-pressed={on} aria-label={label} onClick={onClick} />
}

export function SettingsModal({ value, onChange, onClose }: Props) {
  const set = <K extends keyof UserSettings>(k: K, v: UserSettings[K]) => onChange({ ...value, [k]: v })
  return (
    <div className="modal-bg" onClick={onClose} data-testid="settings">
      <div className="panel modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <h2>Settings</h2>
        <div className="setting">
          <label>
            Graphics quality<small>Lower quality disables glow layers for weaker devices</small>
          </label>
          <div className="seg">
            {['Low', 'Medium', 'High'].map((l, i) => (
              <button key={l} className={value.quality === i ? 'on' : ''} onClick={() => set('quality', i)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="setting">
          <label>Sound volume</label>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={value.volume}
            onChange={(e) => set('volume', Number(e.target.value))}
            aria-label="Sound volume"
          />
        </div>
        <div className="setting">
          <label>
            Ambient music<small>Generated live in your browser</small>
          </label>
          <Toggle on={value.music} label="Music" onClick={() => set('music', !value.music)} />
        </div>
        <div className="setting">
          <label>Show names</label>
          <Toggle on={value.showNames} label="Show names" onClick={() => set('showNames', !value.showNames)} />
        </div>
        <div className="setting">
          <label>Minimap</label>
          <Toggle on={value.minimap} label="Minimap" onClick={() => set('minimap', !value.minimap)} />
        </div>
        <div className="row end" style={{ marginTop: 14 }}>
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
