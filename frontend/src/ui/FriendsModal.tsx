import { useCallback, useEffect, useState, type SubmitEvent } from 'react'
import { friendAccept, friendRemove, friendRequest, friendsList, type FriendLists, type Presence } from '../game/net/api'

interface Props {
  online: boolean
  onJoin: (p: Presence) => void
  onSignIn: () => void
  onChanged: (lists: FriendLists) => void
  onClose: () => void
  /** signed-in username, or null for a guest */
  account: string | null
}

function where(p: Presence | null | undefined): string {
  if (!p) return 'Offline'
  return p.mode === 'quick' ? 'In Quick Play' : 'In a private arena'
}

/** Friends: add by username, answer requests, see who is playing and join them. Accounts only. */
export function FriendsModal({ online, onJoin, onSignIn, onChanged, onClose, account }: Props) {
  const [lists, setLists] = useState<FriendLists | null>(null)
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)

  // confirmations fade; errors stay until the next action
  useEffect(() => {
    if (!msg?.ok) return
    const t = setTimeout(() => setMsg(null), 4000)
    return () => clearTimeout(t)
  }, [msg])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const load = useCallback(async () => {
    try {
      const l = await friendsList()
      setLists(l)
      onChanged(l)
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not load friends.' })
    }
  }, [onChanged])

  // refresh while open so presence stays current
  useEffect(() => {
    if (!account || !online) return
    void load()
    const t = setInterval(() => void load(), 10000)
    return () => clearInterval(t)
  }, [account, online, load])

  const act = async (fn: () => Promise<string | void>) => {
    setBusy(true)
    setMsg(null)
    try {
      const text = await fn()
      if (text) setMsg({ ok: true, text })
      await load()
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Something went wrong.' })
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  const add = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault()
    const who = name.trim()
    void act(async () => {
      const r = await friendRequest(who)
      setName('')
      return r === 'accepted' ? `You and ${who} are now friends.` : `Request sent to ${who}.`
    })
  }

  return (
    <div className="modal-bg" onClick={onClose} data-testid="friends">
      <div className="panel modal friends" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Friends">
        <h2>Friends</h2>
        {!account ? (
          <>
            <p className="account-note">Friends need an account, so they can find you by your username on any device.</p>
            <div className="account-actions">
              <button className="btn" onClick={onSignIn}>
                Sign in
              </button>
              <button className="btn" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
            <form className="friend-add" onSubmit={add}>
              <input
                aria-label="Friend's username"
                placeholder="Add by username"
                data-testid="friend-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={16}
                required
              />
              <button className="btn" disabled={busy || !online || !name.trim()} data-testid="friend-add">
                Add
              </button>
            </form>
            {msg && (
              <p className={msg.ok ? 'account-ok' : 'menu-error'} role={msg.ok ? 'status' : 'alert'} data-testid="friend-msg">
                {msg.text}
              </p>
            )}
            {!online && <p className="account-note">The server is offline: friends need it.</p>}

            {lists && lists.incoming.length > 0 && (
              <>
                <h3 className="history-title">Requests</h3>
                <ul className="friend-list" data-testid="friend-incoming">
                  {lists.incoming.map((f) => (
                    <li key={f.username}>
                      <span className="who">
                        <b>{f.username}</b>
                        <small>Lv {f.level}</small>
                      </span>
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() => void act(async () => void (await friendAccept(f.username)))}
                        data-testid={`accept-${f.username}`}
                      >
                        Accept
                      </button>
                      <button className="btn" disabled={busy} onClick={() => void act(async () => void (await friendRemove(f.username)))}>
                        Decline
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}

            <h3 className="history-title">Your friends</h3>
            {!lists ? (
              <p className="account-note">Loading…</p>
            ) : lists.friends.length === 0 ? (
              <p className="account-note">No friends yet. Add someone by their username.</p>
            ) : (
              <ul className="friend-list" data-testid="friend-list">
                {lists.friends.map((f) => (
                  <li key={f.username} data-testid={`friend-${f.username}`}>
                    <span className={'dot' + (f.presence ? ' on' : '')} aria-hidden />
                    <span className="who">
                      <b>{f.username}</b>
                      <small>
                        Lv {f.level} · {where(f.presence)}
                      </small>
                    </span>
                    {f.presence && (
                      <button className="btn-play friend-join" onClick={() => onJoin(f.presence!)} data-testid={`join-${f.username}`}>
                        Join
                      </button>
                    )}
                    {confirm === f.username ? (
                      <button
                        className="btn danger"
                        disabled={busy}
                        onClick={() => void act(async () => void (await friendRemove(f.username)))}
                      >
                        Remove?
                      </button>
                    ) : (
                      <button className="btn" aria-label={`Remove ${f.username}`} onClick={() => setConfirm(f.username)}>
                        ✕
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {lists && lists.outgoing.length > 0 && (
              <>
                <h3 className="history-title">Waiting for an answer</h3>
                <ul className="friend-list" data-testid="friend-outgoing">
                  {lists.outgoing.map((f) => (
                    <li key={f.username}>
                      <span className="who">
                        <b>{f.username}</b>
                        <small>Lv {f.level}</small>
                      </span>
                      <button className="btn" disabled={busy} onClick={() => void act(async () => void (await friendRemove(f.username)))}>
                        Cancel
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="account-actions">
              <button className="btn" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
