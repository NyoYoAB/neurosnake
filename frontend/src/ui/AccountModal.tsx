import { useEffect, useState, type SubmitEvent } from 'react'
import { changePassword, login, logout, register } from '../game/net/api'

interface Props {
  /** signed-in username, or null for a guest */
  account: string | null
  online: boolean
  /** current in-game name (used if a guest identity has to be created first) */
  name: string
  onAccount: (username: string | null) => void
  onClose: () => void
}

type Tab = 'signin' | 'create'

/** Sign in, create an account from the current guest, change password, sign out. No email is collected. */
export function AccountModal({ account, online, name, onAccount, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('signin')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    setDone(null)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault()
    void run(async () => {
      const r = tab === 'create' ? await register(name, username.trim(), password) : await login(username.trim(), password)
      setPassword('')
      onAccount(r.username)
    })
  }

  const submitChange = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault()
    void run(async () => {
      await changePassword(password, next)
      setPassword('')
      setNext('')
      setDone('Password changed. Other devices were signed out.')
    })
  }

  return (
    <div className="modal-bg" onClick={onClose} data-testid="account">
      <div className="panel modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Account">
        {account ? (
          <>
            <h2>Account</h2>
            <p className="account-who">
              Signed in as <b data-testid="account-name">{account}</b>
            </p>
            <form className="account-form" onSubmit={submitChange}>
              <label>
                Current password
                <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required maxLength={128} />
              </label>
              <label>
                New password
                <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} maxLength={128} />
              </label>
              <button className="btn" disabled={busy || !online}>
                Change password
              </button>
            </form>
            {done && (
              <p className="account-ok" role="status">
                {done}
              </p>
            )}
            {error && (
              <p className="menu-error" role="alert">
                {error}
              </p>
            )}
            <div className="account-actions">
              <button
                className="btn"
                data-testid="sign-out"
                onClick={() => {
                  logout()
                  onAccount(null)
                }}
              >
                Sign out
              </button>
              <button className="btn" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>{tab === 'create' ? 'Create account' : 'Sign in'}</h2>
            <div className="seg account-tabs" role="tablist">
              <button role="tab" aria-selected={tab === 'signin'} className={tab === 'signin' ? 'on' : ''} onClick={() => setTab('signin')}>
                Sign in
              </button>
              <button role="tab" aria-selected={tab === 'create'} className={tab === 'create' ? 'on' : ''} onClick={() => setTab('create')} data-testid="tab-create">
                Create account
              </button>
            </div>
            <p className="account-note">
              {tab === 'create'
                ? 'Your current stats and match history come with you. No email needed, which also means a forgotten password cannot be recovered: keep it safe.'
                : 'Sign in to continue your progress on this device.'}
            </p>
            <form className="account-form" onSubmit={submit}>
              <label>
                Username
                <input
                  data-testid="account-username"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  minLength={3}
                  maxLength={16}
                  pattern="[A-Za-z0-9_\-]{3,16}"
                  title="3 to 16 letters, digits, _ or -"
                />
              </label>
              <label>
                Password
                <input
                  data-testid="account-password"
                  type="password"
                  autoComplete={tab === 'create' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={tab === 'create' ? 8 : 1}
                  maxLength={128}
                />
              </label>
              <button className="btn-play account-submit" data-testid="account-submit" disabled={busy || !online}>
                {tab === 'create' ? 'Create account' : 'Sign in'}
              </button>
            </form>
            {!online && <p className="account-note">The server is offline: accounts need it.</p>}
            {error && (
              <p className="menu-error" role="alert" data-testid="account-error">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}
