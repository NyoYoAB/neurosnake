# NeuroSnake — Implementation Status

_Last updated: 2026-11-19 · branch `feature/us-02-multiplayer` · stories [US-01](https://github.com/NyoYoAB/neurosnake/issues/1), [US-02](https://github.com/NyoYoAB/neurosnake/issues/3)_

## Architecture (decided)

| Layer | Choice | Why |
|---|---|---|
| Rendering | **PixiJS 8** (WebGL) inside **React 19 + TypeScript + Vite 8** | Thousands of tinted/additive sprites at 60 FPS; React only for menus and HUD |
| Simulation | Fixed 20 Hz step, deterministic (seeded mulberry32 RNG), spatial hashing | Same rules are mirrored in the Python server for authoritative multiplayer (US-02) |
| Shared rules | `shared/game-config.json` | One source of tuning numbers for client and server |
| Body model | Head-path trail (head-first point list trimmed by arc length) | O(1) movement per tick; the client can rebuild bodies from head positions, so network snapshots stay small |
| Rendering of bodies | Trail resampled every frame at `0.42·radius` from the interpolated head | Smooth sliding scales and smooth tail at any frame rate |
| Audio | WebAudio synthesis at runtime (SFX + generative ambient pad) | Original sound with no asset licensing |
| Backend | FastAPI + WebSockets + Pydantic + SQLAlchemy (Postgres; SQLite locally) | Required stack; Redis is configured but not used yet (single instance) |
| Netcode | Server-authoritative 20 Hz; per-client interest area; heads per tick, full trail on first sight, food as deltas; binary snapshot frames (heads as changes from what the client last received); client plays snapshots from a 2-tick buffer and predicts its own serpent ahead of it | Bodies cost nothing on the wire; the renderer interpolates exactly as offline; your own steering answers at once |

```
frontend/src/game/sim/      deterministic simulation (world, bots, spatial hash, rng, config)
frontend/src/game/render/   Pixi scene, procedural serpents, particles, biomes, textures
frontend/src/game/net/      online session: snapshot buffer, NetWorld mirror, HTTP API
frontend/src/game/          client orchestrator, local session, input, audio
backend/app/sim/            Python port of the simulation (bit-identical RNG)
backend/app/                FastAPI app, rooms, protocol, security, persistence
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
- Five biome regions (Celestial core plus Jungle, Crystal, Volcanic and Abyssal sectors): tinted floor, nebulae, animated decor, biome-tinted parallax motes, and real terrain since US-06 (see Phase 4).
- HUD: stage badge with progress bar, mass, kills, rank, top-10 leaderboard (your own rank shown below it when outside the top 10), kill feed, FPS, minimap with biome sectors.
- Death screen: killer or cause, peak and final mass, kills, best rank, survival time, peak stage, new-best badge. Respawn instantly (Enter), spectate (follows your killer, otherwise the leader), or return to the menu.
- Settings (saved locally): graphics quality (glow layers), volume, music, names, minimap.

## Done: Phase 2, Online Multiplayer Foundation (US-02)

- **Authoritative Python server** (`backend/`): the simulation is ported rule for rule (movement, turn limit, boost drain and drops, eating, evolution, body and head-on collisions, wall, death food, spawn shield) with the same mulberry32 RNG (verified bit for bit against the TypeScript). One asyncio task per room ticks at 20 Hz; 20 bots cost about 2 ms per tick.
- **Rooms:** Quick Play fills the busiest room with free slots (24 humans, bots top the arena up to 20 serpents). **Private Arena** creates a 6-character code (no 0/O/1/I) with 8 bots; friends join by code or by an invite link (`?arena=CODE`). Empty rooms close automatically.
- **Guest sessions:** `POST /api/guest` issues an HMAC-signed token (90 days, no personal data). A dropped connection keeps the serpent gliding for 15 s, and reconnecting with the same token re-attaches to it (automatic client retries with backoff).
- **Protocol and security:** every client message is validated by Pydantic (`extra=forbid`, bounded numbers, finite angles); 512-byte message cap; per-connection token-bucket rate limits with disconnect on abuse; 8 sockets per IP; origin allow-list; names normalised and stripped server-side; per-IP limits on guest and arena creation; strict security headers (CSP without `unsafe-eval`, `frame-ancestors 'none'`, nosniff, no-referrer, HSTS in production). `NS_SECRET` is mandatory in production. Slow clients get their queue dropped and a full resync instead of unbounded memory.
- **Client:** `NetSession` buffers snapshots and plays them back one per tick with gentle speed-up or slow-down to hold a 2-tick buffer, so the existing renderer interpolates unchanged. Menu shows real server status (buttons are disabled with "Server offline" when it is unreachable), live player count, and this week's top scores. In game: arena code with one-click invite link, ping, reconnecting toast, and a disconnect dialog with the server's reason.
- **Persistence:** every finished online life is stored (SQLAlchemy async; SQLite locally, Postgres via `NS_DATABASE_URL`). `GET /api/leaderboard?period=day|week|all` (Quick Play only) and `GET /api/me` (profile and last 10 matches).
- **Operations:** `GET /api/health`, Prometheus-format `GET /metrics` (extended and protected in US-14). The backend can serve the built frontend (`NS_STATIC_DIR`), which was verified in a browser under the strict CSP.

## Done: Phase 3, Classes and abilities (US-03)

Pick a class in the menu (remembered between sessions). Each has a signature ability on **E / Q / Shift / right-click** or the on-screen ability button, a cooldown ring in the HUD, a distinct sound and a visual effect. All tuning is in `shared/game-config.json` (`classes`) and is read by both simulations; the server is authoritative online.

| Class | Ability | Effect | Cooldown | Passive |
|---|---|---|---|---|
| Viper | Dash | 1.2 s at 2.6× speed, no mass cost (replaces boost) | 8 s | turns 10% faster |
| Phantom | Phase | 1.6 s passing through bodies; cannot kill or be hit, cannot be drained (translucent) | 12 s | none |
| Titan | Bulwark | 2 s immune to body crashes and wins every head-on | 14 s | boost drains 25% less |
| Storm | Surge | instantly devours all food within 280 units (shockwave) | 9 s | magnet reach ×1.3 |
| Venom | Corrode | 4 s aura draining 5%/s of mass from rivals within 200 units, absorbing 60% of it | 12 s | its kills leave 90% of the victim's mass instead of 75% |

Bots get a random class and use abilities situationally (Viper dashes when hunting, Phantom and Titan defend when danger is high, Storm surges near rich food, Venom corrodes nearby rivals). Protocol: `cls` in `hello`/`spawn`, `x` in input, flag 4 (ability active) and `c` (class) in snapshots, your own `ab: [cooldown, active]`. The wall still kills everyone; the spawn shield still blocks Venom drain.

## Done: Phase 3, Evolution choices and Predator Instinct (US-04)

- **Evolution Choice:** each new stage reached in a life (Hunter, Predator, Titan, Leviathan) offers 3 random upgrades; pick with **1 / 2 / 3** or tap a card. Play continues while the cards are up. Skipping several stages at once queues one offer per stage. Shrinking back below a stage and regrowing gives nothing extra. Bots take an upgrade as well. The server decides online: offers are rolled by the simulation, and the client only sends `{t:"up", i}`.

| Upgrade | Effect per level | Max |
|---|---|---|
| Swift Fins | +8% movement speed | 3 |
| Coil Muscles | +15% turning | 3 |
| Gravity Maw | +35% food reach | 3 |
| Deep Lungs | boosting burns 20% less mass | 2 |
| Quick Nerve | ability cooldown -15% | 3 |
| Iron Scales | head-ons count you as 15% heavier | 2 |
| Glutton | food worth 12% more | 2 |

- **Predator Instinct** (**R** or the Instinct button, 4 s, 18 s cooldown): a sensory pulse that rings nearby serpents red (threat: over 15% heavier) or green (prey: under 80% of your mass), points edge arrows at those off screen, and marks rich remains in gold. It runs in the client and uses only data the client already receives, so it gives no information advantage online.

## Done: Phase 3, Energy storms and rare mutations (US-05)

- **Energy storms:** the first forms 40–70 s into an arena, then one every 45–80 s after the last ends. Each lasts 30 s, has a radius of 420–620 and drifts slowly (it turns back before reaching the wall). After a 3 s warm-up (rings pulse, harmless), anyone inside loses 3.5% of their mass per second (never below the starting mass). Meanwhile the storm keeps spawning rich crystals worth 3–6, up to 140 at a time: dangerous but rich. Small bots (under 90 mass) flee; bigger ones dive in. The client shows a violet field with rotating rings and lightning, a minimap marker, a "storm forming" alert with a sound, and an "Energy storm: draining mass" badge while you are inside.
- **Rare mutations:** up to 6 bright, throbbing fragments float in the arena (half of new ones appear inside a storm). Eating one grants a random mutation to hold for 30 s; unleash it with **F** or the mutation button:
  - **Phase Dash:** 1.6 s at 1.8× speed while passing through bodies.
  - **Reinforced Scales:** 5 s immune to body crashes.
  - **Energy Burst:** knocks 12% of the mass off every rival within 260 units, scattered as food just beyond the victim's reach. It shakes the screen.
  - Bots use mutations situationally.
- **Online:** storms (`st`), food kind, your mutation (`mu`) and mutation looks (flags 8 and 16) are in the snapshot; `m` in input uses the mutation. Ability, upgrade and mutation events are now forwarded to clients. Before this, online players got no ability sounds or shockwaves (a bug since US-03).
- **Parity fix:** Python used banker's rounding where JavaScript rounds halves up. Durations and cooldowns now go through `js_round`.
- **Menu fix:** a missed health check showed "Server offline" for 15 s. The menu now re-checks every 2 s after a miss. Found through a flaky e2e run.

## Done: Phase 4, Biome terrain (US-06)

Every region now plays differently. The layout is generated from a fixed seed (`terrain` in `shared/game-config.json`) by the same code in `frontend/src/game/sim/terrain.ts` and `backend/app/sim/terrain.py`; tests in both languages assert identical reference values, so the client draws exactly what the server simulates and no layout needs to be sent.

| Biome | Hazard | Effect |
| :--- | :--- | :--- |
| Celestial Garden (core) | 4 portal gates | Step in and you emerge from the linked gate on the far side of the arena, body laid out behind you (3 s cooldown so you are not bounced back) |
| Emerald Jungle (east) | 12 thornbrakes | Speed ×0.7 while your head is inside |
| Crystal Caverns (south) | 22 crystal pillars | Solid: hitting one kills you. Phantom Phase and Phase Dash do not pass through crystal; only the spawn shield does |
| Volcanic Rift (west) | 9 lava pools | Burn 10% of your mass per second; serpents of 14 mass or less die in it |
| Abyssal Ocean (north) | 7 whirlpools | Twist your heading, strongest at the centre |

- Hazards keep a 70-unit gap from each other and stay inside 90% of the radius (whirlpools inside 78%, so their swirl cannot fling you into the wall).
- Serpents never spawn within 160 units of a pillar, lava, whirlpool or gate. Food that would land inside a pillar is pushed to its edge.
- Bots see nearby pillars, lava and whirlpools as danger when choosing a heading (pre-filtered once per think, so bots stay cheap).
- New death causes `pillar` and `lava`, with their own death-screen headline (SHATTERED, BURNED) and text. The wall now also shows SHATTERED, and a timed-out connection DISCONNECTED.
- **Online:** a portal jump emits a `warp` event. The room re-sends that snake in full (`nw`) on the tick after the jump, because the snapshot delta format assumes the head moved a short step.
- **Client:** crystal pillars, thornbrakes and lava crust are drawn once; molten lava, whirlpool spirals and spinning gates are animated only when on screen. Pillars, lava, whirlpools and gates are on the minimap. Entering a region shows a one-line hint in the feed (not when you hop straight back across a border), and the HUD exposes the current biome. A portal jump has shockwaves at both gates and its own sound.
- **Test fix:** the socket test helper did not unpack batched frames (several messages sent as one JSON array to a client that falls behind). The browser client always did; one new test hit it intermittently.

## Done: binary snapshots (US-16)

Snapshots now travel as compact binary frames instead of JSON text.

- **What is packed:** the parts sent every tick.
  - **Serpent heads:** sent as the change from what this client last received. Ids are the difference from the previous row's id. Positions are in 1/8 units, angles in 1/4096 turns, mass in tenths.
  - **New serpents:** their trails as small steps.
  - **Food and eat events:** fixed fields, with food sorted by id.
  - **The rest** (leaderboard, your abilities, deaths, storms and so on) stays a small JSON object at the end of the frame. The layout is documented in `backend/app/snapcodec.py`.
- **Compatibility:** the browser asks for binary with `bin: 1` in its hello. Clients that don't ask (the load test, tools, older builds) still get JSON. Control messages (welcome, pong, award, errors) stay JSON either way.
- **Staying in step:**
  - The server keeps, per client, what it last sent of each serpent, and resets it on every full resync (join, reconnect, slow-client overflow).
  - A head without a baseline is sent in full instead of as a change.
  - If the browser ever gets a frame it cannot read, it reconnects, which starts again from a full snapshot.
  - When the server falls behind, queued binary frames are batched into one frame; text messages in between keep their order.
- **Measured with `backend/loadtest.py`:** a local server, 24 players for 20 s per run, two runs per format, generator on the same machine:

  | Format | Payload (kbit/s per player) | Est. after deflate (kbit/s per player) | Median message |
  | :--- | :--- | :--- | :--- |
  | JSON | 118–124 | 35–37 | 600 B |
  | Binary | 42–49 | 18–21 | 210 B |

  - Payload is about 62% smaller. On the wire (permessage-deflate, which uvicorn already negotiates) it is about 45% smaller.
  - "After deflate" is an estimate: the load test runs every message through a per-connection deflate stream.
- **Server CPU:** packing in Python costs about 8 µs more per snapshot than `json.dumps`, which is written in C. That is about 0.2 ms per tick for 24 players, out of the 50 ms budget. The slowest tick in the load test did not change measurably (9–12 ms for both formats).
- **Load test:** `--binary` asks for binary snapshots. Bandwidth is now divided by the players that actually connected (it used to include refused ones). For a local run, raise `NS_MAX_CONNS_PER_IP` and `NS_GUESTS_PER_IP_PER_MIN`.

## Done: client-side prediction of your own serpent (US-15)

Online, your serpent now answers your steering at once. Before, your head moved only when the server's snapshot came back and played out of the buffer: your ping plus about 100 ms.

- **How it works:**
  1. The client counts its own ticks (one per 50 ms of real time while you steer) and numbers each input with `q`.
  2. Each of your snapshots carries `iq`: the last client tick it includes. The server extrapolates it from the last input (one tick per tick while you send nothing new), so no clock sync is needed. A new life or a new connection clears it.
  3. The client draws your serpent from the newest snapshot it has (also the ones still waiting in the buffer), then replays your inputs after `iq` with the simulation's own movement rules: turn rate, boost and its drain, Viper's dash, Phase Dash, the speed, turn and drain upgrades, thorns, whirlpools and lava. At most 12 ticks (600 ms) are predicted, and prediction stops at a portal.
  4. When a snapshot disagrees with what was drawn, the difference fades out in a fraction of a second instead of snapping. A jump of more than 60 units (a portal, a resync) snaps.
- **Everything else is unchanged:** other serpents, food and deaths still play from the buffer, and the server still decides everything. Only your own drawn serpent is ahead, and the rest of its body follows the confirmed trail.
- **Measured on this machine** (local server, so a ping of about 0):
  - A half turn shows on screen about 125 ms before the server's copy completes it, which is the buffer plus one tick. With a real ping, the gain is your ping plus that.
  - With random steering and boosting for 10 seconds, the drawn head moves as smoothly as the server's copy: 99th-percentile speed per frame 570 against 488, maximum 642 against 525.
  - Corrections have a median of 0.06 units and reach about 25 units when an input arrives just after a server tick. They are eased out.
- **Not done:** predicting eating, growth and deaths (your serpent can look like it passed food a moment before the food disappears). Binary snapshots and spreading rooms across processes remain in Pending.

## Done: Phase 6, operations dashboards (US-14)

See how the live server is doing, and get told when it struggles.

- **`/metrics` is protected.**
  - With `NS_METRICS_TOKEN` set, it needs `Authorization: Bearer <token>`. The check is constant-time.
  - Without a token, it is open in development and **not served at all (404) in production**. Before this story it was public.
- **Metrics:**
  - Players and arenas by mode.
  - The slowest arena's tick time against the 50 ms budget.
  - Late ticks.
  - Lives stored and failed saves.
  - Sockets accepted and refused.
  - HTTP responses by status class.
  - Invalid messages and slow-client resyncs.
  - Uptime and version.
  - Every series is declared from the start (as 0), so `rate()` works from the first scrape.
- **Bug fixed:** tick time was one series per room, all labelled only by mode. With two Quick Play arenas the same series appeared twice, which Prometheus rejects for the whole scrape. It is now one series per mode, the slowest arena. Labelling by room would have leaked private arena codes.
- **Monitoring stack:** `docker compose --profile monitoring up -d` (opt-in) adds Prometheus 3.16 and Grafana 13.3.
  - **Prometheus:** keeps 30 days of data and isn't exposed outside the stack. It reads the token from a compose secret and refuses to start without one.
  - **Grafana:** listens on 127.0.0.1 only; reach it through an SSH tunnel. Admin password from a secret; no sign-up, no anonymous access, no update checks or usage reporting. Its datasource and the **NeuroSnake operations** dashboard are provisioned and read-only.
  - **Dashboard panels:**
    - Server up, players, arenas, lives in 24 h, uptime.
    - Players by mode.
    - Tick time against the budget.
    - Late ticks.
    - Lives stored and failures.
    - Sockets.
    - HTTP by class.
    - Client problems.
    - Firing alerts.
- **Alerts** (`deploy/prometheus/alerts.yml`), each with unit tests run by `promtool` in CI:
  - Server down 2 minutes.
  - An arena above 60% of its tick budget for 5 minutes.
  - More than 30 late ticks a minute.
  - Any failed save.
  - More than 5% server errors.
- **Not done (owner decision):** sending alerts anywhere. That needs an Alertmanager plus an email, chat or pager account. Alerts show on the dashboard and in Prometheus for now.

## Done: Phase 5, friends (US-13)

Play with people you know.

- **Accounts only.** Friends find each other by username, so a guest is asked to sign in first. The API answers 403 to a guest and 401 without a token.
- **Requests:** add someone by username (case is ignored). They see a request with a count badge on the menu's **Friends** button and can accept or decline. Asking someone who already asked you makes you friends at once. You can cancel your own pending request.
- **Limits:** 100 friends and 20 pending outgoing requests per player; the friend endpoints are rate-limited per IP.
- **Presence and Join:** accepted friends (and only them; a pending request reveals nothing) see whether you are offline, in Quick Play or in a private arena. **Join** puts you in the same arena: the private arena by its code, or the same Quick Play arena when it still has space. If that arena filled up or closed, normal matchmaking applies. The list refreshes every 10 seconds while open.
- **Remove** asks for a confirmation and removes the friendship on both sides.
- **Storage:** a `friends` table holds one row per side (`out`, `in` or `ok`), so each list is one indexed query. It is created on start like the other tables.
- **Menu:** the Settings button is now a gear icon, to make room for **Friends** beside **Sign in**.
- **Not done:** chat and party invites (a friend has to be playing for you to join). Blocking is covered by removing; a separate block list would be a later story if abuse shows up.

## Done: Phase 5, seasonal leaderboards (US-12)

A fresh race every month.

- **Seasons are calendar months (UTC)**, numbered from November 2026 (Season 1), set in `seasons` in `shared/game-config.json`. Nothing is deleted when a season ends: a season is a time window over the recorded lives, so past standings stay viewable.
- **`GET /api/leaderboard?period=`** takes:
  - `season` (the default): this season.
  - `last`: last season's final standings.
  - `day`, `week`, `all`.
  - It returns the season (name, dates, seconds left) and the top Quick Play runs. Private arenas don't count.
  - With a bearer token, it also returns **your own place** and best mass, even if you are far below the top 20. Ties are broken the same way in the list and in your rank (first to reach the score ranks higher).
- **Menu:** the leaderboard panel shows:
  - the season name and time left;
  - Season / Week / All time / Last season tabs;
  - the top 8;
  - a **You #N** row.
  - It refreshes after each game.
- **Not done (owner decision):** prizes for season winners. A reward cosmetic for the top players of a season is easy to add on top of `period=last`.

## Done: Phase 5, unlockable cosmetics (US-11)

Something to show for progress: six skins you earn online.

- **The six skins and what earns them:**
  - **Voidglass:** level 3.
  - **Bloodmoon:** level 6.
  - **Wyrmscale:** level 10.
  - **Starforge:** the Heavyweight achievement.
  - **Phantom Silk:** the Survivor achievement.
  - **Crown of Ash:** the Crowned achievement.
- **One set of rules, enforced by the server.** The rules live in `cosmetics` in `shared/game-config.json`, read by both the client and the server.
  - The server checks ownership against the database when a player joins and on every respawn. An unearned skin is replaced by the default, so a modified client can't wear one online.
  - `GET /api/me` lists the owned skins, and the `award` message reports newly unlocked ones (death screen and feed).
- **Menu picker:**
  - Locked skins are greyed out with a padlock.
  - Clicking one previews it and shows what earns it, without wearing it.
  - A previously chosen skin that isn't owned here (signed out, other device) falls back to the default.
- **Offline:** the last owned list confirmed by the server is cached, so earned skins can be worn in solo play.
- **Bots and food never use unlockable skins.** They draw only from the 10 base skins on both sides, so the shared simulations stay identical. A test checks that the Python palettes match the client's.
- **Fix: a test that broke at UTC midnight.** The US-09 old-database test assumed no daily mission would complete; after midnight one did. It now counts the mission bonus like the other progression test.

## Done: Phase 5, daily missions and achievements (US-10)

Reasons to come back every day, judged entirely by the server from the lives it recorded (`backend/app/goals.py`).

- **Three daily missions per player:**
  - Each player gets their own three each UTC day, picked deterministically from their id and the date (stable all day, different between players). A mission's progress is read from that day's recorded online lives.
  - The pool:
    - devour N serpents
    - play N lives
    - reach N mass in one life
    - survive N minutes in one life
    - finish in the top N (only after 30 s alive)
    - spend N minutes in the arena
  - Completing a mission pays 40–140 XP once; the claim is stored, so a mission can't pay twice.
- **13 achievements**, permanent:
  - One life: First Blood, Massacre, Heavyweight, Leviathan, World Serpent, Survivor, Endless, Crowned.
  - Lifetime: Regular, Veteran, Slayer, Ascendant, Mythic.
- **Rewards reach the player as they happen.** After storing a life, the server sends an `award` message to the player's connection: completed missions, new achievements, level-up. The death screen lists them, and the in-game feed announces them.
- **Progress dialog** now has three tabs:
  - **Overview:** level and history.
  - **Missions:** progress bars and the time until they renew.
  - **Achievements:** unlocked and locked.
- **Menu:** the level chip shows how many of today's missions are done (e.g. `1/3`).
- **API:** `GET /api/me` adds `missions`, `missionsReset` (seconds) and `achievements`.
- **Fix: lost results on SQLite.**
  - The problem: SQLite (local and e2e; production is PostgreSQL) allows one writer, and a transaction that reads before writing fails at once if another writer is active. With 30 results arriving at once, 12 were lost with "database is locked".
  - The fix: writes now go through one lock per process, and the database uses WAL mode (set once at start-up), so readers don't wait for writers.
  - A test stores 30 simultaneous results plus reads, and loses none.
- **Fix: the feed is cleared on returning to the menu,** so game messages no longer sit over the logo.
- **Test fix:** on the 2-CPU CI runner, the private-arena e2e test now allows 20 s for the second page's first paint, like the other first-paint waits.

## Done: Phase 5, XP, levels and match history (US-09)

Every online life now counts toward a level.

- **Server-authoritative XP.** When a life ends in Quick Play or a private arena, the server computes XP from what it measured itself (`backend/app/progress.py`). A client cannot claim XP, and solo play earns none.
  - Time alive: 1 XP per 6 s, capped at 100.
  - Peak mass: 1 XP per 40, capped at 500.
  - Kills: 15 XP each, capped at 450.
  - Placement: 50 / 25 / 10 XP for 1st / top 3 / top 10, only after 30 s alive, so dying right after spawning in a small arena earns nothing.
- **Levels:** reaching level *n* takes 50·n·(n−1) XP in total (level 2 at 100, level 10 at 4,500), capped at level 100.
- **Death screen** shows the XP the server awarded (`+N XP`), sent with the death report.
- **Menu:** a level chip with a progress bar. It opens **Your progress**: level ring, XP to the next level, online games, total kills, best mass, and the last 10 matches (when, mode, peak, kills, time, rank, XP). The menu reloads it each time it shows, so it is current after a game. Guests see a hint that signing in keeps progress everywhere.
- **API:** `GET /api/me` adds `xp`, `level`, `levelXp`, `levelNeed`, and `xp` per recent match.
- **Database:** `guests.xp` and `matches.xp`. `create_all` only creates missing tables, so start-up now also adds missing columns to an existing database (additive, with defaults, idempotent). A test upgrades a database in the old schema and keeps its data.
- **Test fix:** the shared `startSolo` e2e helper now shields the hatchling the moment it spawns. Under heavy parallel load (12 FPS) a bot sometimes ate it before the test set the shield. The mobile touch test uses the helper too: 12/12 at 6 workers.

## Done: Phase 5, Accounts (US-08)

Players can keep their progress across devices. Accounts are optional; guests play exactly as before.

- **Create an account from your guest identity** (menu, **Sign in**, then **Create account**). The account is attached to the identity you already play with, so your stats, match history and best runs come with you.
- **Credentials:** a username (3–16 letters, digits, `_` or `-`, unique regardless of case) and a password (8–128 characters, not the username).
- **No email is collected.** That also means a forgotten password cannot be recovered, and the form says so. Email recovery would need an email provider account (an owner decision).
- **Sign in on another device:** that device switches to the account's identity. Any guest progress it had stays with the guest. **Sign out** forgets the session, and the next online game starts a fresh guest.
- **Change password:** signs out every other session. Each account stores a "sessions valid after" time, checked wherever a token is accepted: the HTTP API, refreshing a guest token, and the game socket. So a revoked token can neither renew itself nor join a game.
- **Security:**
  - Passwords are hashed with salted `scrypt` (16 MiB, from the Python standard library, so no new dependency), off the event loop.
  - An unknown username costs a full hash too, and gets the same error as a wrong password, so neither timing nor message reveals which names exist.
  - Rate limits: 10 account requests per minute per IP. After 5 failed sign-ins, a username gets one more try every 3 minutes.
  - Inputs are length-capped.
- **API:** `POST /api/account/register` (with the guest's bearer token), `POST /api/account/login`, `POST /api/account/password`. `GET /api/me` now includes `account`. The menu confirms a stored session with the server when it comes online, and drops it if it was revoked.
- **Accessible form:** labelled inputs with `autocomplete` hints (password managers work), browser validation, and Escape closes the dialog.
- **Limit (multi-instance):** revocation times are cached per server process. With several game servers behind a load balancer, they would need to be shared (Redis is already in the stack).
- **Test fixes, found by running the full suite:**
  - The US-06 terrain test depended on the random spawn biome. Entering a region announces it unless you hop straight back to the previous one, and the HUD can miss a short stay in the core. It now records the portal jump itself.
  - The quick-play streaming check measured wall-clock ticks over 1 s, which failed on an overloaded machine. It now uses 2 s. The server's own step costs about 3 ms of its 50 ms budget with 20 snakes, and the Apex adds about 0.5 ms.
  - Test fixtures moved to `tests/conftest.py`.

## Done: Phase 4, the Apex creature event (US-07)

A shared arena event: every 4–5.5 minutes (the first after 2.5–3.5 minutes) the **Abyssal Wyrm** rises. Tuning is under `apex` in `shared/game-config.json`, and the rules are the same in both simulations.

- **Arrival:** a 6 s warning (APEX banner, a deep roar, a feed hint "bite its glowing tail, never its body"), then it rises at the rim, coiled along it: 2,200 mass, about 4,400 units long.
- **Hunt:** it chases the nearest serpent within 1,500 units at 80% of normal speed, otherwise patrols. It turns back from the rim and ignores every terrain hazard.
- **Its body kills, and nothing can kill it by collision.** That includes a Titan's Bulwark head-on.
- **Its tail is the weak point.** The last 20% of the body glows gold. A head that touches it bites instead of dying: the Wyrm loses 2% of its arrival mass, the biter gains 60% of that, and each serpent can bite once every 0.5 s.
- **Slain** below 40%: its body becomes a feast (70% of its remaining mass), the biter who took the most gets the kill, and a big shockwave plays.
- **Departure:** otherwise it returns to the deep after 75 s, leaving nothing behind.
- **On screen:** a health bar at the top shows the 40% mark and the time left; the minimap shows a pulsing red marker; bites have particles and a sound.
- It is not a bot: it has no brain, is never respawned as one, and is left out of the leaderboard.
- **Online:** the Apex is sent arena-wide as `ax` (`[id, x, y, share left, ticks left]`), so the bar and minimap work even when it is off screen. Snake flag 32 marks it, `apex` lifecycle events go to everyone, and `bite` events go to those who can see them.
- **Test infrastructure fixes:**
  - `npm run dev` silently moved to 5421 when 5420 was busy. That is the e2e port, so the e2e suite reused it, and it proxied to the wrong game server.
    - Dev now uses `strictPort`.
    - e2e runs on 5431, and its backend allows that origin.
  - With deadly terrain, unshielded scripted solo tests sometimes died mid-check. They now start through a `startSolo` helper that shields the player.
  - The mobile Boost test matched the Deep Lungs upgrade card, whose text mentions boosting. It now uses an exact name match.

## Done: Deployment, PWA and iOS shell (part of Phase 6)

- **One production image** (`Dockerfile`): Node builds the client, a slim Python image runs the server as a non-root user and serves the client; health check included. `docker-compose.yml` adds PostgreSQL 16 with a read-only, no-new-privileges game container. Secrets come from `.env` (`.env.example` documents them; compose refuses to start without `NS_SECRET` and `POSTGRES_PASSWORD`).
- **Caching:** hashed `/assets/*` are immutable for a year; `index.html`, `sw.js` and the manifest are `no-cache`, so deploys take effect immediately.
- **Installable web app (PWA):** manifest, maskable and Apple touch icons, iOS full-screen meta tags, safe-area insets for notches. A service worker caches the shell so **Solo Survival works offline** (verified: installed, went offline, reloaded, played). Online play is never cached.
- **iOS app (Capacitor 8):** `frontend/ios/` Xcode project with NeuroSnake icon (opaque 1024², App Store requirement) and splash, full-screen with no status bar, `ITSAppUsesNonExemptEncryption=false`. `VITE_SERVER_URL=https://your-server npm run build:ios` builds and syncs (it refuses to build without an https server URL), then `npm run open:ios` opens Xcode.
- **CI:** a `docker` job builds the image, starts the compose stack with PostgreSQL and smoke-tests health, the page, CSP, guest creation (a database write) and the leaderboard query. Since US-14 it also checks:
  - `/metrics` returns 404 without a token in production.
  - The alert-rule unit tests pass under `promtool`.
  - With the monitoring profile started: the token is required; Prometheus's config is valid and it scrapes the game (target up) and loaded the rules.
  - In Grafana: its datasource is healthy, it has the dashboard, and a query through it works. Anonymous requests are refused. The backend job also runs the server tests against a PostgreSQL service. A separate `iOS build` workflow (macOS runner, only when the native shell changes or on demand) compiles the app for the simulator without signing.
  - Since US-17: a backup is made with `deploy/backup.sh`, contains table data, restores into the running stack, and old backups are pruned; the `https` profile renders with the game port on 127.0.0.1, the Caddyfile validates, and Caddy refuses to start without `NS_DOMAIN`.
- **HTTPS and backups for a free VM (US-17):** an optional `https` compose profile adds Caddy, which gets and renews a free Let's Encrypt certificate for `NS_DOMAIN` and proxies HTTP and WebSockets to the game. `NS_BIND=127.0.0.1` keeps the game port private, so `NS_TRUST_PROXY=true` cannot be abused with a forged `X-Forwarded-For`. `deploy/backup.sh` writes a compressed `pg_dump` (checked with `pg_restore --list` before it is kept) and keeps 14 days; run it from cron. `deploy/FREE_VM.md` walks through an Oracle Cloud Always Free VM with a DuckDNS name at no cost.
- **Load test** (`backend/loadtest.py`, measured on this Windows laptop with the generator on the same machine): **24 players in one room plus bots: 17.7 ms per tick (budget 50 ms), about 94 kbit/s per player, no stalls.** (That was JSON; since US-16 the browser receives binary snapshots: about 45 kbit/s of payload per player, see US-16.) **72 players in one process (3 rooms): delivery drops to about 13–14 snapshots/s.** The process is CPU-bound, so one process should host about one full room until rooms are spread across processes (see Pending). When a client falls behind, its queued messages are coalesced into one frame.

## Test evidence (run locally on 2026-11-18/19, Windows 11, Node 22.23, Python 3.14)

| Suite | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | clean |
| Unit (Vitest) | `npm test` | **82/82 passed** (US-16 adds 6: the browser decoder reads the server-written fixture exactly as the server's own decoder does, feeds the world mirror like JSON, refuses a head change without its baseline and a truncated frame; the session asks for binary and plays it, and reconnects on an unreadable frame; the follow-up fixes in #33 add 2 connection-lifecycle tests; US-15 adds 11 prediction tests: one predicted tick equals one real simulation tick for turning, boost drain with upgrades, Viper dash, Phase Dash, whirlpool and thorns; prediction stops at a portal; replaying unapplied inputs; interpolation within a tick and between known positions; the 12-tick cap and an invalid ack; corrections eased, and snapped after a teleport; US-11 adds 3 cosmetics tests: unlockables listed once after the base skins, the same unlock rules as the server, bots and food never in unlockable skins; US-07 adds 6 Apex tests: warning then arrival at the rim and off the leaderboard, a safe tail bite with its cooldown, body kills while nothing kills the Apex, slain feast and kill credit, leaving empty-handed, a full visit on the real terrain inside the arena; US-06 adds 8 terrain tests: reference layout shared with Python, hazards in their biome and apart, pillar death even while phased, lava burn and lava death, thorn slowdown, whirlpool swirl, portal jump with body and cooldown, hazard-free spawns and food; US-05 adds 9 tests: storm schedule and lifetime, warm-up then drain with the floor, crystals inside and capped, fragment pickup, expiry, fragment count, Phase Dash, Reinforced Scales, Energy Burst; US-04 adds 8 upgrade tests: offer on new stage, pick once, once per life, queued offers, maxed never offered, Swift Fins, Iron Scales, Glutton; US-03 adds 8 ability tests: activation, duration and cooldown, Viper dash speed and no cost, Phantom phasing vs. the same fatal crash without it, Titan body immunity and head-on win, Storm surge, Venom drain, richer Venom kills): snapshot mirror rebuilds bodies within 0.5 units of the simulation, death-then-drop, full resync, server ranking; RNG determinism, formulas, movement, turn limit, boost drain and drops, eating, evolve event, body kill and credit, death-to-food, wall death, head-on, spawn shield, deterministic bot sim, bots survive and grow, perf budget |
| Backend (pytest) | `python -m pytest` | **101/101 passed** (US-16 adds 5: 700 ticks of a busy room decode to the JSON snapshots within quantization, with the delta state equal on both sides, through a forced resync; a missing baseline falls back to absolute heads; batch frames and mixed text/binary order in the outbox; binary snapshots over the socket with JSON control messages; the shared fixture is current; #33 adds 4; US-15 adds 2: the input ack follows the client clock, ignores older inputs, takes the last of several inputs between two ticks, and clears on a new life and a new connection; numbered input over the socket; US-14 adds 3: the exposition format checked like Prometheus would (typed samples, no duplicate series) with two Quick Play arenas and no arena codes leaked; counters moving with real socket and HTTP traffic; the scrape token and production's 404 without one; US-13 adds 4: requests, accepting, declining, cancelling and removing on both sides; the pending cap; presence only for accepted friends and joining a friend's Quick Play arena by code; a code beating the busiest-arena rule, and a stale code falling back to matchmaking; US-12 adds 3: season numbering and dates, every period with your own place, private arenas excluded and anonymous calls, and your rank matching your row when scores tie; US-11 adds 4: palettes match the client, unlock rules, bots and food on base skins only, and the server replacing an unearned skin until the achievement is granted; US-10 adds 6: daily missions stable, varied and distinct, day stats and mission progress, achievement rules, missions paying once and achievements unlocking once, awards reaching the player over the socket, 30 simultaneous results stored without locking; US-09 adds 4: XP rules and caps, the level curve, upgrading an existing database, and XP awarded on an online death, reported to the client and stored in the profile; US-08 adds 5 account tests: hashing and rules, registering keeps the guest identity and signing in elsewhere returns it, conflicts and validation, generic errors and brute-force throttling, password change revoking other sessions over HTTP, token refresh and the socket; US-07 adds the same Apex scenarios in Python and a socket test that the warning, arrival and `ax` tracking reach the client; US-06 adds the same terrain scenarios in Python and a socket test that a portal jump re-sends the whole body; US-05 adds the same scenarios in Python, a check that `js_round` matches JavaScript, and a socket test for forwarded ability events, the storm snapshot and using a mutation; US-04 adds the upgrade scenarios in Python and an offer/pick round trip over the socket; US-03 adds the same ability scenarios in Python plus an ability round trip over the socket) (adds static serving, cache headers and the CSP): RNG parity with TS, formulas, movement and turn limit, trimming, boost, eating and evolution, wall, body kill credit, spawn shield, bots survive, determinism; tokens (forgery, expiry), name cleaning, room codes, security headers, guest refresh, private room auth, bad hello, forged token, foreign origin, snapshots and input and ping and leaderboard and result recording, two players in a private arena, wrong code, reconnection to the same snake, oversized message |
| Lint | `ruff check` + `ruff format --check` | clean |
| E2E (Playwright) | `npx playwright test` | **21 passed, 15 skipped by design** (US-16: every online test now runs on binary snapshots, and the Quick Play test checks that snapshots arrive as binary frames while control messages stay text; US-15 adds an online test: the drawn head finishes a turn before the server copy does and stays less than 400 units ahead; US-13 adds a two-browser test: create two accounts, send and accept a request through the badge, see the friend playing and follow them into the same arena; US-12 extends the progression test: the season name, your own place after a Quick Play life, switching periods; US-11 adds: locked skins can be previewed with their requirement but not worn, and a skin the server confirmed earlier is worn in solo play; US-10 extends the progression test: rewards listed on the death screen, the menu chip's mission count, the Missions and Achievements tabs; US-09 adds: an online life ends, the death screen shows the server's XP, and the menu's level chip opens the history with that match on top; US-08 adds: create an account in the menu, sign out, wrong then right password on a fresh device, session kept after reload; US-07 adds: Apex warning, health bar, a safe tail bite, departure; US-06 adds: portal jump to the far side, the Volcanic Rift toast and HUD biome, a lava death with the BURNED screen; US-05 adds: storm alert and in-storm warning, unleash a held mutation with F; US-04 adds: grow, choose an upgrade with the keyboard, see it owned, Predator Instinct activates and cools down; US-03 adds: pick Titan, trigger the ability, see the cooldown, choice persists after reload; desktop and mobile). It starts the real server on :8011 |
| Build | `npm run build` | OK, main chunk 641 KB (195 KB gzip) |

E2E coverage, online: Quick Play join, server-side steering, ticks streaming; Private Arena create, invite link pre-fills the code, friend joins, both see each other on the live leaderboard, leaving removes the serpent for others; wrong code error; server offline disables online buttons while Solo still works. Offline: menu with live arena, mouse steering converges to the aimed heading, keyboard override, boost drains mass, eating grows the snake, stage HUD updates, death screen, spectate, respawn, 6 s of unscripted play, and touch joystick plus BOOST on a Pixel 7 profile.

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
5. The first US-02 CI run failed in every Python job: `requirements.txt` pinned SQLAlchemy without its asyncio extra, so a clean install lacked `greenlet` (the local venv happened to have it). Fixed with `SQLAlchemy[asyncio]` plus a `greenlet` pin, verified in a freshly created venv (25/25).
6. The strict CSP blanked the production build (Pixi compiles shaders with `new Function`, and fonts are `data:` URLs). Fixed with `pixi.js/unsafe-eval` and `font-src data:`, verified in a browser.

## Pending (next stories)

| Phase | Work | Status |
|---|---|---|
| 2+ | Client-side prediction (US-15) and binary snapshots (US-16) done. Several server processes with a Redis room directory (capacity beyond one full room per process); faster input parsing | planned |
| 3 | Done: classes, evolution choices, Predator Instinct, energy storms, rare mutations. Possible later: Territory Control, Revenge and Rivalry | done |
| 4 | Biome terrain (US-06) and the Apex creature event (US-07) done; more creature art, mobile tuning | mostly done |
| 5 | Accounts (US-08), XP, levels and match history (US-09), missions and achievements (US-10), cosmetics (US-11), seasonal leaderboards (US-12), friends (US-13) | done |
| 6 | Dashboards and alerts for /metrics (US-14) and HTTPS plus backups for a self-hosted VM (US-17) done. Creating the hosting account and domain, App Store submission (Apple developer account, signing), alert delivery | needs owner accounts |

## Blockers

- **Docker is not installed on this machine**, so the image and compose stack are verified only by the CI `docker` job (it was not run locally).
- **No Mac here:** the iOS project was generated and configured on Windows but never compiled locally. The `iOS build` workflow compiles it on a macOS runner. Store release needs an Apple Developer account, signing, and a hosted server URL.
- **Public deployment** needs a hosting account and credentials from the owner (none are configured for this repo).

## How to run

```bash
cd frontend
npm install
npm run dev          # http://localhost:5420
npm test             # unit tests
npx playwright test  # e2e (starts its own servers on :5431 and :8011)
```
