"""FastAPI entry point: HTTP API, the game WebSocket, metrics and (optionally) the built frontend."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import Counter
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError

from .db import Database
from .protocol import (
    MAX_MESSAGE_BYTES,
    PROTOCOL_VERSION,
    Hello,
    Input,
    Leave,
    PickUpgrade,
    Ping,
    Spawn,
    View,
    client_message,
)
from .room import Outbox, Player, Room
from .rooms import RoomError, RoomManager
from .security import IpLimiter, clean_name, new_guest_id, sign_token, valid_room_code, verify_token
from .settings import Settings, get_settings

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("neurosnake")


class GuestIn(BaseModel):
    name: str = Field(default="", max_length=64)
    token: str | None = Field(default=None, max_length=200)


class AppState:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.db = Database(settings.database_url)
        self.pending: set[asyncio.Task[Any]] = set()
        self.rooms = RoomManager(settings, self.on_result)
        self.conns_per_ip: Counter[str] = Counter()
        self.guest_limiter = IpLimiter(rate=settings.guests_per_ip_per_min / 60, burst=settings.guests_per_ip_per_min)
        self.room_limiter = IpLimiter(rate=6 / 60, burst=6)
        self.started = time.time()
        self.connections_total = 0
        self.rejected_total = 0

    def on_result(self, guest_id: str, name: str, mode: str, result: dict[str, Any]) -> None:
        task = asyncio.get_running_loop().create_task(self._save(guest_id, name, mode, result))
        self.pending.add(task)
        task.add_done_callback(self.pending.discard)

    async def _save(self, guest_id: str, name: str, mode: str, result: dict[str, Any]) -> None:
        try:
            await self.db.record_match(guest_id, name, mode, result)
        except Exception:
            log.exception("could not record match for %s", guest_id)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    state = AppState(settings)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await state.db.init()
        state.rooms.start()
        yield
        await state.rooms.shutdown()
        if state.pending:
            await asyncio.gather(*state.pending, return_exceptions=True)
        await state.db.close()

    app = FastAPI(title="NeuroSnake", version="0.2.0", lifespan=lifespan, docs_url=None if settings.is_production else "/api/docs")
    app.state.ns = state

    if "*" not in settings.origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=sorted(settings.origins),
            allow_methods=["GET", "POST"],
            allow_headers=["Authorization", "Content-Type"],
        )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):  # type: ignore[no-untyped-def]
        response = await call_next(request)
        h = response.headers
        h.setdefault("X-Content-Type-Options", "nosniff")
        h.setdefault("Referrer-Policy", "no-referrer")
        h.setdefault("X-Frame-Options", "DENY")
        h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        h.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; "
            "connect-src 'self' ws: wss:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        )
        if settings.is_production:
            h.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
        path = request.url.path
        if path.startswith("/api/"):
            h.setdefault("Cache-Control", "no-store")
        elif path.startswith("/assets/"):
            h.setdefault("Cache-Control", "public, max-age=31536000, immutable")  # content-hashed
        elif path in ("/", "/index.html", "/sw.js", "/manifest.webmanifest"):
            h.setdefault("Cache-Control", "no-cache")
        return response

    def client_ip(conn: Request | WebSocket) -> str:
        if settings.trust_proxy:
            fwd = conn.headers.get("x-forwarded-for")
            if fwd:
                return fwd.split(",")[0].strip()
        return conn.client.host if conn.client else "?"

    def bearer_guest(request: Request) -> str:
        auth = request.headers.get("authorization", "")
        token = auth[7:] if auth.lower().startswith("bearer ") else ""
        gid = verify_token(settings.secret, token)
        if gid is None:
            raise HTTPException(401, "invalid or expired session")
        return gid

    # ---------------- HTTP API ----------------
    @app.post("/api/guest")
    async def guest(body: GuestIn, request: Request) -> dict[str, Any]:
        """Creates (or refreshes) an anonymous guest identity. No personal data is collected."""
        if body.token:
            gid = verify_token(settings.secret, body.token)
            if gid is not None:
                return {"token": sign_token(settings.secret, gid), "guestId": gid}
        if not state.guest_limiter.allow(client_ip(request)):
            raise HTTPException(429, "too many requests")
        gid = new_guest_id()
        await state.db.ensure_guest(gid, clean_name(body.name))
        return {"token": sign_token(settings.secret, gid), "guestId": gid}

    @app.post("/api/rooms")
    async def create_room(request: Request) -> dict[str, Any]:
        bearer_guest(request)
        if not state.room_limiter.allow(client_ip(request)):
            raise HTTPException(429, "too many arenas created; wait a minute")
        try:
            room = state.rooms.create_private()
        except RoomError as e:
            raise HTTPException(503, e.message) from e
        return {"code": room.code, "maxPlayers": room.max_humans}

    @app.get("/api/rooms/{code}")
    async def room_info(code: str) -> dict[str, Any]:
        code = code.upper()
        room = state.rooms.rooms.get(code) if valid_room_code(code) else None
        if room is None or room.closed or room.mode != "private":
            raise HTTPException(404, "arena not found")
        return {"code": room.code, "players": room.humans, "maxPlayers": room.max_humans}

    @app.get("/api/me")
    async def me(request: Request) -> dict[str, Any]:
        gid = bearer_guest(request)
        prof = await state.db.profile(gid)
        if prof is None:
            return {"name": None, "games": 0, "totalKills": 0, "bestMass": 0, "recent": []}
        return prof

    @app.get("/api/leaderboard")
    async def leaderboard(period: str = "week") -> dict[str, Any]:
        days = {"day": 1, "week": 7, "all": None}.get(period, 7)
        return {"period": period if period in ("day", "week", "all") else "week", "entries": await state.db.leaderboard(days)}

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "ok": True,
            "version": app.version,
            "protocol": PROTOCOL_VERSION,
            "rooms": len(state.rooms.rooms),
            "players": sum(r.humans for r in state.rooms.rooms.values()),
        }

    @app.get("/metrics", response_class=PlainTextResponse)
    async def metrics() -> str:
        rooms = list(state.rooms.rooms.values())
        lines = [
            "# TYPE neurosnake_rooms gauge",
            f"neurosnake_rooms {len(rooms)}",
            "# TYPE neurosnake_players gauge",
            f"neurosnake_players {sum(r.humans for r in rooms)}",
            "# TYPE neurosnake_connections_total counter",
            f"neurosnake_connections_total {state.connections_total}",
            "# TYPE neurosnake_rejected_total counter",
            f"neurosnake_rejected_total {state.rejected_total}",
            "# TYPE neurosnake_tick_ms gauge",
        ]
        for r in rooms:
            lines.append(f'neurosnake_tick_ms{{mode="{r.mode}"}} {r.tick_ms:.3f}')
        lines.append("# TYPE neurosnake_uptime_seconds gauge")
        lines.append(f"neurosnake_uptime_seconds {time.time() - state.started:.0f}")
        return "\n".join(lines) + "\n"

    # ---------------- game socket ----------------
    @app.websocket("/ws")
    async def game_socket(ws: WebSocket) -> None:
        origin = ws.headers.get("origin")
        if "*" not in settings.origins and origin is not None and origin not in settings.origins:
            state.rejected_total += 1
            await ws.close(code=4003, reason="origin not allowed")
            return
        ip = client_ip(ws)
        if state.conns_per_ip[ip] >= settings.max_conns_per_ip:
            state.rejected_total += 1
            await ws.close(code=4029, reason="too many connections")
            return
        state.conns_per_ip[ip] += 1
        state.connections_total += 1
        try:
            await ws.accept()
            await _session(ws)
        finally:
            state.conns_per_ip[ip] -= 1
            if state.conns_per_ip[ip] <= 0:
                del state.conns_per_ip[ip]

    async def _error(ws: WebSocket, code: str, message: str, close: int = 4000) -> None:
        try:
            await ws.send_text(json.dumps({"t": "error", "code": code, "message": message}))
            await ws.close(code=close, reason=code)
        except Exception:  # noqa: S110 - the socket is already gone
            pass

    async def _session(ws: WebSocket) -> None:
        try:
            raw = await asyncio.wait_for(ws.receive_text(), timeout=10)
            if len(raw) > MAX_MESSAGE_BYTES:
                raise ValueError("too big")
            hello = client_message.validate_json(raw)
            if not isinstance(hello, Hello):
                raise ValueError("expected hello")
        except (TimeoutError, ValueError, ValidationError, WebSocketDisconnect, RuntimeError):
            await _error(ws, "bad_hello", "Expected a hello message.")
            return
        if hello.v != PROTOCOL_VERSION:
            await _error(ws, "version", "Please reload: the game was updated.")
            return
        guest_id = verify_token(settings.secret, hello.token)
        if guest_id is None:
            await _error(ws, "auth", "Session expired. Please reload.", 4001)
            return
        code = hello.code.upper() if hello.code else None
        if hello.mode == "private" and (code is None or not valid_room_code(code)):
            await _error(ws, "no_room", "That arena code is not valid.")
            return
        try:
            room = state.rooms.find_for(guest_id, hello.mode, code)
        except RoomError as e:
            await _error(ws, e.code, e.message)
            return

        outbox = Outbox(ws.send_text)
        outbox.kick = lambda: asyncio.get_running_loop().create_task(_kick(ws))
        old = room.players.get(guest_id)
        if old is not None and old.outbox is not None:
            old.outbox.kick()
        player = room.join(guest_id, hello.name, hello.skin, outbox, hello.vw, hello.vh, hello.cls)
        await ws.send_text(room.welcome(player))
        writer = asyncio.get_running_loop().create_task(_write(outbox, ws))
        left = False
        try:
            left = await _read_loop(ws, room, player, outbox)
        finally:
            writer.cancel()
            if player.outbox is outbox:
                if left:
                    room.leave(player)
                else:
                    room.disconnect(player)

    async def _kick(ws: WebSocket) -> None:
        try:
            await ws.close(code=4002, reason="replaced by a new connection")
        except Exception:  # noqa: S110 - the socket is already gone
            pass

    async def _write(outbox: Outbox, ws: WebSocket) -> None:
        try:
            await outbox.run()
        except (WebSocketDisconnect, RuntimeError, asyncio.CancelledError):
            pass
        except Exception:
            log.exception("writer failed")
            await _kick(ws)

    async def _read_loop(ws: WebSocket, room: Room, player: Player, outbox: Outbox) -> bool:
        """Returns True when the player left on purpose."""
        while True:
            try:
                raw = await ws.receive_text()
            except (WebSocketDisconnect, RuntimeError):
                return False
            if player.outbox is not outbox:
                return False  # replaced by a newer connection
            if len(raw) > MAX_MESSAGE_BYTES:
                await _error(ws, "too_big", "Message too large.", 1009)
                return False
            try:
                msg = client_message.validate_json(raw)
            except ValidationError:
                player.abuse += 5
                if player.abuse > 50:
                    await _error(ws, "protocol", "Too many invalid messages.", 1008)
                    return False
                continue
            if isinstance(msg, Input):
                if player.input_bucket.allow():
                    room.set_input(player, msg.a, msg.b, msg.x, msg.m)
                else:
                    player.abuse += 1
                    if player.abuse > 400:
                        await _error(ws, "flood", "Too many messages.", 1008)
                        return False
            elif isinstance(msg, Spawn):
                room.respawn(player, msg.name, msg.skin, msg.cls)
            elif isinstance(msg, PickUpgrade):
                if player.input_bucket.allow():
                    room.pick_upgrade(player, msg.i)
            elif isinstance(msg, View):
                player.vw, player.vh = msg.vw, msg.vh
            elif isinstance(msg, Ping):
                if player.input_bucket.allow(0.5):
                    outbox.push(json.dumps({"t": "pong", "c": msg.c}))
            elif isinstance(msg, Leave):
                return True
            elif isinstance(msg, Hello):
                player.abuse += 5

    static = Path(settings.static_dir) if settings.static_dir else None
    if static is not None and static.is_dir():
        app.mount("/", StaticFiles(directory=static, html=True), name="static")

    @app.exception_handler(RoomError)
    async def room_error(_: Request, exc: RoomError) -> JSONResponse:
        return JSONResponse({"detail": exc.message}, status_code=503)

    return app


app = create_app()
