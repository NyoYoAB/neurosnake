import { useState } from 'react'
import type { GameMode, NetHud } from '../game/client'

interface Props {
  net: NetHud
  mode: GameMode
  onMenu: () => void
}

/** Connection progress, failures, and the private-arena invite while playing online. */
export function ConnectionOverlay({ net, mode, onMenu }: Props) {
  const [copied, setCopied] = useState(false)

  if (net.status === 'closed' && mode !== 'menu') {
    return (
      <div className="modal-bg" data-testid="net-error">
        <div className="panel modal" style={{ textAlign: 'center' }}>
          <h2>Disconnected</h2>
          <p>{net.error ?? 'The connection to the arena was lost.'}</p>
          <button className="btn primary" onClick={onMenu} autoFocus>
            Back to menu
          </button>
        </div>
      </div>
    )
  }

  const invite = () => {
    const url = `${location.origin}${location.pathname}?arena=${net.room}`
    const done = () => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, () => window.prompt('Share this link', url))
    else window.prompt('Share this link', url)
  }

  return (
    <>
      {(net.status === 'connecting' || (mode === 'connecting' && net.status === 'live')) && (
        <div className="net-toast" data-testid="net-connecting">
          <span className="spinner" /> Entering the arena…
          <button className="btn" onClick={onMenu}>
            Cancel
          </button>
        </div>
      )}
      {net.status === 'reconnecting' && (
        <div className="net-toast warn" data-testid="net-reconnecting">
          <span className="spinner" /> Connection lost, reconnecting…
        </div>
      )}
      {mode !== 'menu' && net.status === 'live' && (
        <div className="net-info" data-testid="net-info">
          {net.mode === 'private' && net.room && (
            <button className="btn arena-chip" onClick={invite} title="Copy invite link" data-testid="arena-chip">
              Arena <b data-testid="arena-code-live">{net.room}</b> {copied ? '✓ copied' : '· invite'}
            </button>
          )}
          <span className={'ping' + (net.ping > 180 ? ' bad' : net.ping > 90 ? ' meh' : '')}>{net.ping} ms</span>
        </div>
      )}
    </>
  )
}
