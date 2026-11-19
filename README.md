# NeuroSnake — Evolve or Be Eaten

A multiplayer browser survival game: steer an evolving serpent, eat, grow, evolve, and outplay rivals.

See `IMPLEMENTATION_STATUS.md` for current status.

## Quick start (Solo Survival, offline)

```bash
cd frontend
npm install
npm run dev   # open http://localhost:5420
```

Controls: mouse to steer, hold click / Space / W to boost. Keyboard: A/D or arrows. Touch: drag to steer, BOOST button.

## Stack

React 19 + TypeScript + Vite 8 + PixiJS 8 (frontend) · FastAPI + WebSockets + SQLAlchemy + PostgreSQL/Redis (backend, in progress).
No generative AI anywhere: all opponents are deterministic algorithms.
