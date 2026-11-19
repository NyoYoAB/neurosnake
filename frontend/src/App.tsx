import { useEffect, useRef, useState } from 'react'
import { GameClient, type DeathInfo, type HudState, type UserSettings } from './game/client'
import { DeathScreen } from './ui/DeathScreen'
import { Hud } from './ui/Hud'
import { Menu } from './ui/Menu'
import { SettingsModal } from './ui/SettingsModal'
import { TouchControls } from './ui/TouchControls'
import { loadProfile, loadSettings, saveProfile, saveSettings, type LocalProfile } from './ui/prefs'

export function App() {
  const host = useRef<HTMLDivElement>(null)
  const [client, setClient] = useState<GameClient | null>(null)
  const [hud, setHud] = useState<HudState | null>(null)
  const [death, setDeath] = useState<DeathInfo | null>(null)
  const [settings, setSettings] = useState<UserSettings>(loadSettings)
  const [showSettings, setShowSettings] = useState(false)
  const [profile, setProfile] = useState<LocalProfile>(loadProfile)

  useEffect(() => {
    const c = new GameClient()
    let alive = true
    const unsubs: (() => void)[] = []
    void c.mount(host.current!).then(() => {
      if (!alive) return
      unsubs.push(c.onHud(setHud), c.onDeath(setDeath))
      c.applySettings(loadSettings())
      setClient(c)
    })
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
  const play = (p: LocalProfile) => {
    setProfile(p)
    saveProfile(p)
    setDeath(null)
    client?.startSolo(p.name, p.skin)
  }

  return (
    <>
      <div className="stage" ref={host} />
      {client && hud && (
        <div className="overlay">
          <Hud h={hud} onSettings={() => setShowSettings(true)} />
          {mode === 'playing' && <TouchControls client={client} />}
          {mode === 'menu' && (
            <Menu profile={profile} best={client.best} onPlay={play} onSettings={() => setShowSettings(true)} />
          )}
          {mode === 'dead' && death && (
            <DeathScreen
              info={death}
              spectating={hud.spectating}
              onRespawn={() => {
                setDeath(null)
                client.respawn()
              }}
              onSpectate={() => client.spectate()}
              onMenu={() => {
                setDeath(null)
                client.toMenu()
              }}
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
