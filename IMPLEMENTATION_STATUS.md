# NeuroSnake — Implementation Status

_Last updated: 2026-11-18 · branch `feature/us-01-playable-core` · story [US-01](https://github.com/NyoYoAB/neurosnake/issues/1)_

## Architecture (decided)

| Layer | Choice | Why |
|---|---|---|
| Rendering | **PixiJS 8** (WebGL) inside **React 19 + TypeScript + Vite 8** | Thousands of tinted/additive sprites at 60 FPS; React only for menus and HUD |
| Simulation | Fixed 20 Hz step, deterministic (seeded mulberry32 RNG), spatial hashing | Same rules are mirrored in the Python server for authoritative multiplayer (US-02) |
| Shared rules | `shared/game-config.json` | One source of tuning numbers for client and server |
| Body model | Head-path trail (head-first point list trimmed by arc length) | O(1) movement per tick; the client can rebuild bodies from head positions, so network snapshots stay small |
| Rendering of bodies | Trail resampled every frame at `0.42·radius` from the interpolated head | Smooth sliding scales and smooth tail at any frame rate |
| Audio | WebAudio synthesis at runtime (SFX + generative ambient pad) | Original sound with no asset licensing |
| Backend (US-02) | FastAPI + WebSockets + Pydantic + SQLAlchemy (Postgres; SQLite locally) + Redis (optional) | Required stack |

```
frontend/src/game/sim/      deterministic simulation (world, bots, spatial hash, rng, config)
frontend/src/game/render/   Pixi scene, procedural serpents, particles, biomes, textures
frontend/src/game/          client orchestrator, local session, input, audio
frontend/src/ui/            React screens (menu, HUD, death, settings, touch)
shared/game-config.json     tuning shared with the server
```

## Done: Phase 1, Beautiful Playable Core (US-01)

- Main menu with live attract-mode arena behind it, name entry, 10 original skins with animated preview, how-to cards, personal best.
- Smooth 360° steering: mouse aim, keyboard (A/D or arrows), touch floating joystick, boost (hold click, Space, W, Up, or the on-screen BOOST button).
- Boost doubles speed, drains mass (`2 + 1.2%·mass` per second) and drops glowing food behind the tail.
- Growth: radius `8 + 0.9·√mass` (capped at 48), length `50 + 10·mass^0.78`, turn rate falls with size.
- Kills: a head touching another body dies and the body's owner gets the kill. In a head-on clash the smaller snake dies, and near-equal snakes both die. The arena edge is fatal. New spawns get a 2-second shield.
- Death turns the body into food worth 75% of its mass, with a particle explosion, shockwave, screen shake and sound.
- Five evolution stages with visible anatomy: Hatchling (glossy), Hunter (dorsal pattern), Predator (spines, energy sparks), Titan (armour rings, horns), Leviathan (crown, hue-shifting scales, pulsing aura). Each stage-up gets a banner and a fanfare.
- 20 deterministic bots, each with its own aggression, caution and reaction time. They score a fan of headings by food, danger (bodies + wall) and hunting (cutting off smaller heads), and boost to chase or escape. They respawn automatically with unique names.
- Five biome regions are visual only for now (Celestial core plus Jungle, Crystal, Volcanic and Abyssal sectors): tinted floor, nebulae, animated decor, biome-tinted parallax motes. Biome gameplay is pending (Phase 4).
- HUD: stage badge with progress bar, mass, kills, rank, top-10 leaderboard (your own rank shown below it when outside the top 10), kill feed, FPS, minimap with biome sectors.
- Death screen: killer or cause, peak and final mass, kills, best rank, survival time, peak stage, new-best badge. Respawn instantly (Enter), spectate (follows your killer, otherwise the leader), or return to the menu.
- Settings (saved locally): graphics quality (glow layers), volume, music, names, minimap.

## Test evidence (run locally on 2026-11-18, Windows 11, Node 22.23)

| Suite | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | clean |
| Unit (Vitest) | `npm test` | **17/17 passed**: RNG determinism, formulas, movement, turn limit, boost drain and drops, eating, evolve event, body kill and credit, death-to-food, wall death, head-on, spawn shield, deterministic bot sim, bots survive and grow, perf budget |
| E2E (Playwright) | `npx playwright test` | **5 passed, 3 skipped by design** (each test targets either the desktop or the mobile project) |
| Build | `npm run build` | OK, main chunk 584 KB (176 KB gzip) |

E2E coverage: menu with live arena, mouse steering converges to the aimed heading, keyboard override, boost drains mass, eating grows the snake, stage HUD updates, death screen, spectate, respawn, 6 s of unscripted play, and touch joystick plus BOOST on a Pixel 7 profile.

**Measured performance**
- Simulation: 20 bots plus the player cost **< 8 ms per tick** (enforced by a unit test; the 20 Hz budget is 50 ms).
- Browser (Chromium with GPU, 1366×820 and 1400×850): **60 FPS**, sim tick rate **20.0 Hz** during unscripted play.
- GPU-less browser (`--disable-gpu`, like GitHub runners): **23 FPS** at low quality, sim still **20.1 Hz**. CI asserts the real-time tick rate; FPS is gated only with `E2E_GPU=1`.
- **Adaptive quality:** sustained FPS under 40 drops glow quality, and under 30 drops render resolution to 1×. Low quality skips full-screen nebula and mote layers. FPS above 57 restores the user setting.

**Bugs found by testing and fixed:**
1. React StrictMode unmounted the game before Pixi finished `init()`, which crashed `destroy()`.
2. Events raised outside `step()` were silently dropped. They are now queued for the next tick.
3. Duplicate bot names appeared on the leaderboard.
4. The first CI run failed: GPU-less runners timed out because every frame was fill-rate bound, and the sim lost ticks after its 0.25 s per-frame catch-up cap. Fixed with adaptive quality, a lighter low-quality mode, and full sim catch-up (capped at 1 s). A second CI run showed the sim at 8 Hz at 10 FPS: Pixi clamps `ticker.deltaMS` to 100 ms, so slower frames lost time. Frame time now comes from `performance.now()`. Reproduced and verified locally with `CI=1 E2E_NO_GPU=1 npx playwright test --retries=0`.

## Pending (next stories)

| Phase | Work | Status |
|---|---|---|
| 2 | Python authoritative server (mirrored sim), WebSocket rooms, Quick Play matchmaking, Private Arena codes, guest sessions, profiles, reconnection, snapshot interpolation | next |
| 3 | Classes (Viper, Phantom, Titan, Storm, Venom) with abilities and cooldowns, evolution upgrade choices, Predator Instinct, mutations, energy storms | planned |
| 4 | Biome gameplay (hazards, portals), Apex creature event, more creature art, mobile tuning | planned |
| 5 | Accounts, XP and levels, missions, achievements, cosmetics, seasonal leaderboards, friends, match history | planned |
| 6 | Docker Compose (Postgres, Redis), load tests, monitoring, deployment | planned |

## Blockers

- **Docker is not installed on this machine**, so Docker images can be written but not built or verified locally. CI can build them.
- **Public deployment** needs a hosting account and credentials from the owner (none are configured for this repo).

## How to run

```bash
cd frontend
npm install
npm run dev          # http://localhost:5420
npm test             # unit tests
npx playwright test  # e2e (starts its own server on :5421)
```
