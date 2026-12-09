# NeuroSnake — Evolve or Be Eaten

A multiplayer browser survival game: steer an evolving serpent, eat, grow, evolve, and outplay rivals.

See `IMPLEMENTATION_STATUS.md` for current status.

## Quick start (Solo Survival, offline)

```bash
cd frontend
npm install
npm run dev   # open http://localhost:5420
# If port 5420 is busy, run: npm run dev:alternate  (http://localhost:5421)
```

Controls: mouse to steer, hold click / Space / W to boost, E / Shift / right-click for your class ability, R for Predator Instinct, 1 / 2 / 3 to pick an evolution upgrade, F to unleash a mutation. Keyboard: A/D or arrows. Touch: drag to steer, BOOST and ability buttons.

Biomes: portal gates in the core, thornbrakes (slow) in the Emerald Jungle, deadly crystal pillars in the Crystal Caverns, lava in the Volcanic Rift, whirlpools in the Abyssal Ocean.

Every few minutes the Abyssal Wyrm, a colossal Apex creature, rises from the deep and hunts. Its body kills, but its glowing tail can be bitten: bring it below 40% and it becomes a feast.

Online lives earn XP, computed by the server, toward levels; the menu's level chip opens your match history, three daily missions and 13 achievements. Six skins are earned through levels and achievements. The leaderboard runs in monthly seasons. With an account you can add friends by username, see who is playing and join their arena. Accounts are optional: **Sign in** in the menu turns your guest into an account (username and password, no email) so your progress follows you to other devices.

Classes: Viper (Dash), Phantom (Phase), Titan (Bulwark), Storm (Surge), Venom (Corrode). Pick one in the menu; tuning lives in `shared/game-config.json`.

## Online play (local)

```bash
cd backend
python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt   # Windows: .venv\Scripts\pip
.venv/bin/python -m uvicorn app.main:app --port 8000
# in another terminal: cd frontend && npm run dev  (proxies /api and /ws to :8000)
```

Tests: `cd backend && .venv/bin/python -m pytest` · `cd frontend && npm test && npx playwright test` (starts its own server).

Server settings come from `NS_*` environment variables (see `backend/app/settings.py`): `NS_ENV=production` requires `NS_SECRET`; `NS_DATABASE_URL` (e.g. `postgresql+asyncpg://...`); `NS_ALLOWED_ORIGINS`; `NS_STATIC_DIR` to serve the built frontend.

## Deploy

```bash
cp .env.example .env        # set NS_SECRET, POSTGRES_PASSWORD, NS_ALLOWED_ORIGINS
docker compose up -d --build
```

**Free hosting, step by step:** [`deploy/FREE_VM.md`](deploy/FREE_VM.md) (Oracle Cloud Always Free VM, free DuckDNS name, automatic HTTPS, daily backups).

HTTPS: set `NS_DOMAIN`, `NS_TRUST_PROXY=true` and `NS_BIND=127.0.0.1` in `.env`, then `docker compose --profile https up -d --build`. Caddy gets a free certificate and passes WebSockets through to `/ws`. With another TLS proxy, keep the game port private when `NS_TRUST_PROXY=true`. Backups: `./deploy/backup.sh` (run it daily from cron; restore command in the script). Monitoring: `/api/health`, and Prometheus `/metrics` with `NS_METRICS_TOKEN` (off in production without it). `docker compose --profile monitoring up -d` adds Prometheus and Grafana with a ready dashboard and alert rules. Grafana listens on 127.0.0.1:3000 only (`ssh -L 3000:localhost:3000 your-server`); sign in as `admin` with `GRAFANA_ADMIN_PASSWORD`. Load test: `python backend/loadtest.py --url https://your-host --players 24 --binary` (`--binary` receives snapshots the way browsers do; leave it out for the JSON format).

## iOS app

On a Mac with Xcode: `cd frontend && VITE_SERVER_URL=https://your-host npm run build:ios && npm run open:ios`, then sign and run. Add `capacitor://localhost` to `NS_ALLOWED_ORIGINS`. The web build is also installable from Safari (Share, then Add to Home Screen) and plays Solo offline.

## Stack

React 19 + TypeScript + Vite 8 + PixiJS 8 (frontend) · FastAPI + WebSockets + SQLAlchemy + PostgreSQL/Redis (authoritative game server).
No generative AI anywhere: all opponents are deterministic algorithms.
