import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GameClient, type DeathInfo, type HudState, type UserSettings } from './game/client'
import { ARENA_CODE, ApiError, createArena, health, myProfile, storedAccount, syncAccount, cacheSkins, cachedSkins, friendsList, type Award, type FriendLists, type Presence, type Profile } from './game/net/api'
import { BASE_SKINS } from './game/sim/skins'
import { AccountModal } from './ui/AccountModal'
import { FriendsModal } from './ui/FriendsModal'
import { HistoryModal } from './ui/HistoryModal'
import { ConnectionOverlay } from './ui/ConnectionOverlay'
import { DeathScreen } from './ui/DeathScreen'
import { Hud } from './ui/Hud'
import { Menu, type ServerState } from './ui/Menu'
import { SettingsModal } from './ui/SettingsModal'
import { TouchControls } from './ui/TouchControls'
import { loadProfile, loadSettings, saveProfile, saveSettings, type LocalProfile } from './ui/prefs'

function codeFromUrl(): string {
  const c = new URLSearchParams(location.search).get('arena')?.toUpperCase() ?? ''
  return ARENA_CODE.test(c) ? c : ''
}

export function App() {
  const host = useRef<HTMLDivElement>(null)
  const [client, setClient] = useState<GameClient | null>(null)
  const [hud, setHud] = useState<HudState | null>(null)
  const [death, setDeath] = useState<DeathInfo | null>(null)
  const [settings, setSettings] = useState<UserSettings>(loadSettings)
  const [showSettings, setShowSettings] = useState(false)
  const [profile, setProfile] = useState<LocalProfile>(loadProfile)
  const [server, setServer] = useState<ServerState>({ online: null, players: 0 })
  const [busy, setBusy] = useState(false)
  const [menuError, setMenuError] = useState<string | null>(null)
  const [initialCode] = useState(codeFromUrl)
  const [fatal, setFatal] = useState<string | null>(null)
  const [account, setAccount] = useState<string | null>(storedAccount)
  const [showAccount, setShowAccount] = useState(false)
  const [progress, setProgress] = useState<Profile | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [awards, setAwards] = useState<Award[]>([])
  const [showFriends, setShowFriends] = useState(false)
  const [friendRequests, setFriendRequests] = useState(0)
  const onFriendsChanged = useCallback((l: FriendLists) => setFriendRequests(l.incoming.length), [])
  const [cachedOwned, setCachedOwned] = useState<number[]>(cachedSkins)
  // base skins always; unlockables as last confirmed by the server (cached for offline play)
  const owned = useMemo(() => new Set([...BASE_SKINS.map((s) => s.id), ...(progress?.skins ?? cachedOwned)]), [progress, cachedOwned])

  useEffect(() => {
    const c = new GameClient()
    let alive = true
    const unsubs: (() => void)[] = []
    c.mount(host.current!).then(
      () => {
        if (!alive) return
        unsubs.push(
          c.onHud(setHud),
          c.onDeath(setDeath),
          c.onAward((x) => setAwards((list) => [...list, x])),
        )
        c.applySettings(loadSettings())
        setClient(c)
      },
      (e: unknown) => {
        console.error(e)
        if (alive) setFatal('Your browser could not start the WebGL renderer. Try enabling hardware acceleration or another browser.')
      },
    )
    return () => {
      alive = false
      unsubs.forEach((u) => u())
      c.destroy()
    }
  }, [])

  useEffect(() => {
    saveSettings(settings)
    client?.applySettings(settings)
  }, [settings, client])

  const mode = hud?.mode ?? 'menu'

  // whenever the menu shows with the server reachable: load level and history, and confirm the stored
  // session (it may have been signed out elsewhere). The death screen to menu trip refreshes it after a game.
  const inMenu = mode === 'menu'
  useEffect(() => {
    if (!server.online || !inMenu || !account) {
      setFriendRequests(0)
      return
    }
    let alive = true
    friendsList()
      .then((l) => alive && setFriendRequests(l.incoming.length))
      .catch(() => alive && setFriendRequests(0))
    return () => {
      alive = false
    }
  }, [server.online, inMenu, account])

  // rewards belong to the life that just ended: forget them once a new one starts
  useEffect(() => {
    if (mode === 'playing') setAwards([])
  }, [mode])
  useEffect(() => {
    if (!server.online || !inMenu) return
    let alive = true
    myProfile()
      .then((p) => {
        if (!alive) return
        setProgress(p)
        if (p) {
          cacheSkins(p.skins)
          setCachedOwned(p.skins)
          syncAccount(p.account)
          setAccount(p.account)
        }
      })
      .catch((e: unknown) => {
        if (!alive || !(e instanceof ApiError) || e.status !== 401) return
        setProgress(null)
        syncAccount(null)
        setAccount(null)
      })
    return () => {
      alive = false
    }
  }, [server.online, inMenu, account])

  // poll server health while the menu is open, so online buttons reflect reality
  useEffect(() => {
    if (mode !== 'menu') return
    let alive = true
    let t: ReturnType<typeof setTimeout> | undefined
    // re-check every 15 s while online, but every 2 s after a miss so a blip clears quickly
    const check = () =>
      health()
        .then((h) => {
          if (!alive) return
          setServer({ online: h.ok, players: h.players })
          t = setTimeout(check, h.ok ? 15000 : 2000)
        })
        .catch(() => {
          if (!alive) return
          setServer({ online: false, players: 0 })
          t = setTimeout(check, 2000)
        })
    void check()
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [mode])

  const remember = (p: LocalProfile) => {
    setProfile(p)
    saveProfile(p)
    setDeath(null)
    setMenuError(null)
  }

  const playSolo = (p: LocalProfile) => {
    remember(p)
    client?.startSolo(p.name, p.skin, p.cls)
  }
  const playQuick = (p: LocalProfile) => {
    remember(p)
    client?.startOnline(p.name, p.skin, { mode: 'quick' }, p.cls)
  }
  const joinArena = (p: LocalProfile, code: string) => {
    remember(p)
    client?.startOnline(p.name, p.skin, { mode: 'private', code }, p.cls)
  }
  /** follows a friend into the arena they are playing in */
  const joinFriend = (where: Presence) => {
    setShowFriends(false)
    if (where.mode === 'private') joinArena(profile, where.code)
    else client?.startOnline(profile.name, profile.skin, { mode: 'quick', code: where.code }, profile.cls)
  }
  const createAndJoin = async (p: LocalProfile) => {
    remember(p)
    setBusy(true)
    try {
      const { code } = await createArena(p.name)
      client?.startOnline(p.name, p.skin, { mode: 'private', code }, p.cls)
    } catch (e) {
      setMenuError(e instanceof Error ? e.message : 'Could not create an arena')
    } finally {
      setBusy(false)
    }
  }

  const backToMenu = useCallback(() => {
    setDeath(null)
    client?.toMenu()
  }, [client])

  return (
    <>
      <div className="stage" ref={host} />
      {fatal && (
        <div className="modal-bg" role="alert" data-testid="fatal">
          <div className="panel modal" style={{ textAlign: 'center' }}>
            <h2>Cannot start the game</h2>
            <p>{fatal}</p>
          </div>
        </div>
      )}
      {client && hud && (
        <div className="overlay">
          <Hud h={hud} onSettings={() => setShowSettings(true)} onAbility={() => client.useAbility()}
            onInstinct={() => client.useInstinct()}
            onPick={(i) => client.pickUpgrade(i)}
            onMutation={() => client.useMutation()}
          />
          {mode === 'playing' && <TouchControls client={client} />}
          {mode === 'menu' && (
            <Menu
              profile={profile}
              best={client.best}
              server={server}
              initialCode={initialCode}
              busy={busy}
              error={menuError}
              onSolo={playSolo}
              onQuick={playQuick}
              onCreate={(p) => void createAndJoin(p)}
              onJoin={joinArena}
              onSettings={() => setShowSettings(true)}
              account={account}
              onAccount={() => setShowAccount(true)}
              progress={progress}
              onHistory={() => setShowHistory(true)}
              owned={owned}
              onFriends={() => setShowFriends(true)}
              friendRequests={friendRequests}
            />
          )}
          {hud.net && <ConnectionOverlay net={hud.net} mode={mode} onMenu={backToMenu} />}
          {mode === 'dead' && death && (
            <DeathScreen
              info={death}
              awards={awards}
              spectating={hud.spectating}
              onRespawn={() => {
                setDeath(null)
                client.respawn()
              }}
              onSpectate={() => client.spectate()}
              onMenu={backToMenu}
            />
          )}
          {showHistory && progress && <HistoryModal progress={progress} account={account} onClose={() => setShowHistory(false)} />}
          {showFriends && (
            <FriendsModal
              online={server.online === true}
              account={account}
              onJoin={joinFriend}
              onChanged={onFriendsChanged}
              onSignIn={() => {
                setShowFriends(false)
                setShowAccount(true)
              }}
              onClose={() => setShowFriends(false)}
            />
          )}
          {showAccount && (
            <AccountModal
              account={account}
              online={server.online === true}
              name={profile.name}
              onAccount={setAccount}
              onClose={() => setShowAccount(false)}
            />
          )}
          {showSettings && (
            <SettingsModal value={settings} onChange={setSettings} onClose={() => setShowSettings(false)} />
          )}
        </div>
      )}
    </>
  )
}
