"""FastAPI entry point: HTTP API, the game WebSocket, metrics and (optionally) the built frontend."""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import logging
import time
from collections import Counter
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError

from . import metrics
from .cosmetics import allowed_skin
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
from .seasons import public, season, season_number
from .security import (
    DUMMY_HASH,
    IpLimiter,
    check_password,
    clean_name,
    hash_password,
    new_guest_id,
    password_problem,
    sign_token,
    valid_room_code,
    valid_username,
    verify_token_issued,
)
from .settings import Settings, get_settings
from .sim.config import DT
from .sim.skins import BASE_SKINS

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("neurosnake")


class GuestIn(BaseModel):
    name: str = Field(default="", max_length=64)
    token: str | None = Field(default=None, max_length=200)


class Credentials(BaseModel):
    username: str = Field(max_length=32)
    password: str = Field(max_length=256)


class FriendName(BaseModel):
    username: str = Field(min_length=1, max_length=32)


class PasswordChange(BaseModel):
    current: str = Field(max_length=256)
    new: str = Field(max_length=256)


class AppState:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.db = Database(settings.database_url)
        self.pending: set[asyncio.Task[Any]] = set()
        self.rooms = RoomManager(settings, self.on_result)
        self.conns_per_ip: Counter[str] = Counter()
        self.guest_limiter = IpLimiter(rate=settings.guests_per_ip_per_min / 60, burst=settings.guests_per_ip_per_min)
        self.room_limiter = IpLimiter(rate=6 / 60, burst=6)
        #: account endpoints per IP, and failed sign-ins per username (5, then one every 3 minutes)
        self.auth_limiter = IpLimiter(rate=10 / 60, burst=10)
        self.friend_limiter = IpLimiter(rate=1, burst=30)
        self.login_failures = IpLimiter(rate=1 / 180, burst=5)
        #: guest id -> unix time before which its tokens are revoked (0: none / no account)
        self.sessions_after: dict[str, int] = {}
        self.started = time.time()

    def on_result(self, guest_id: str, name: str, mode: str, result: dict[str, Any]) -> None:
        task = asyncio.get_running_loop().create_task(self._save(guest_id, name, mode, result))
        self.pending.add(task)
        task.add_done_callback(self.pending.discard)

    async def skin_for(self, guest_id: str, skin: int) -> int:
        """The requested skin if this player owns it (unlockables are checked against the database), else the default."""
        if skin < BASE_SKINS:
            return max(0, skin)
        try:
            return allowed_skin(skin, await self.db.owned_skins(guest_id))
        except Exception:
            log.exception("could not check skins for %s", guest_id)
            return 0

    async def check_token(self, token: str | None) -> str | None:
        """The guest id of a valid, unexpired and unrevoked token, else None."""
        v = verify_token_issued(self.settings.secret, token or "")
        if v is None:
            return None
        gid, issued = v
        after = self.sessions_after.get(gid)
        if after is None:
            acc = await self.db.get_account(gid)
            after = acc.sessions_after if acc is not None else 0
            if len(self.sessions_after) > 50000:
                self.sessions_after.clear()
            self.sessions_after[gid] = after
        return gid if issued >= after else None

    async def _save(self, guest_id: str, name: str, mode: str, result: dict[str, Any]) -> None:
        try:
            awards = await self.db.record_match(guest_id, name, mode, result)
            metrics.inc("neurosnake_lives_recorded_total", f'mode="{mode}"')
            if awards["missions"] or awards["achievements"] or awards["levelUp"] or awards["skins"]:
                self.rooms.notify(guest_id, {"t": "award", **awards})
        except Exception:
            metrics.inc("neurosnake_record_errors_total")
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
        metrics.inc("neurosnake_http_requests_total", f'status="{response.status_code // 100}xx"')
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

    async def bearer_guest(request: Request) -> str:
        auth = request.headers.get("authorization", "")
        token = auth[7:] if auth.lower().startswith("bearer ") else ""
        gid = await state.check_token(token)
        if gid is None:
            raise HTTPException(401, "invalid or expired session")
        return gid

    # ---------------- HTTP API ----------------
    @app.post("/api/guest")
    async def guest(body: GuestIn, request: Request) -> dict[str, Any]:
        """Creates (or refreshes) an anonymous guest identity. No personal data is collected."""
        if body.token:
            gid = await state.check_token(body.token)
            if gid is not None:
                # Session cutoffs can be one second ahead to invalidate same-second old tokens.
                # Never refresh a valid token into an immediately revoked one.
                issued = max(int(time.time()), state.sessions_after.get(gid, 0))
                return {"token": sign_token(settings.secret, gid, issued), "guestId": gid}
        if not state.guest_limiter.allow(client_ip(request)):
            raise HTTPException(429, "too many requests")
        gid = new_guest_id()
        await state.db.ensure_guest(gid, clean_name(body.name))
        return {"token": sign_token(settings.secret, gid), "guestId": gid}

    @app.post("/api/rooms")
    async def create_room(request: Request) -> dict[str, Any]:
        await bearer_guest(request)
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
        gid = await bearer_guest(request)
        prof = await state.db.profile(gid)
        if prof is None:
            prof = {"name": None, "games": 0, "totalKills": 0, "bestMass": 0, "recent": []}
        acc = await state.db.get_account(gid)
        prof["account"] = acc.username if acc is not None else None
        return prof

    # ---------------- accounts ----------------
    def auth_limit(request: Request) -> None:
        if not state.auth_limiter.allow(client_ip(request)):
            raise HTTPException(429, "Too many requests. Wait a minute.")

    @app.post("/api/account/register")
    async def register(body: Credentials, request: Request) -> dict[str, Any]:
        """Turns the current guest into an account: same identity, so stats and history are kept. No email is collected."""
        gid = await bearer_guest(request)
        auth_limit(request)
        if not valid_username(body.username):
            raise HTTPException(422, "Username: 3 to 16 letters, digits, _ or -.")
        problem = password_problem(body.password, body.username)
        if problem:
            raise HTTPException(422, problem)
        pw_hash = await asyncio.to_thread(hash_password, body.password)
        err = await state.db.create_account(gid, body.username, pw_hash)
        if err == "exists":
            raise HTTPException(409, "You already have an account. Sign out first to create another.")
        if err == "taken":
            raise HTTPException(409, "That username is taken.")
        return {"username": body.username, "guestId": gid, "token": sign_token(settings.secret, gid)}

    @app.post("/api/account/login")
    async def login(body: Credentials, request: Request) -> dict[str, Any]:
        auth_limit(request)
        key = body.username.lower()
        if state.login_failures.blocked(key):
            raise HTTPException(429, "Too many failed attempts for this account. Try again in a few minutes.")
        acc = await state.db.find_account(body.username) if valid_username(body.username) else None
        # an unknown username costs a full hash too, so timing does not reveal which names exist
        ok = await asyncio.to_thread(check_password, body.password, acc.pw_hash if acc is not None else DUMMY_HASH)
        if acc is None or not ok:
            state.login_failures.allow(key)
            raise HTTPException(401, "Wrong username or password.")
        issued = max(int(time.time()), acc.sessions_after)
        return {"username": acc.username, "guestId": acc.guest_id, "token": sign_token(settings.secret, acc.guest_id, issued)}

    @app.post("/api/account/password")
    async def change_password(body: PasswordChange, request: Request) -> dict[str, Any]:
        """Changes the password and signs out every other session."""
        gid = await bearer_guest(request)
        auth_limit(request)
        acc = await state.db.get_account(gid)
        if acc is None:
            raise HTTPException(404, "No account for this session.")
        key = acc.username_key
        if state.login_failures.blocked(key):
            raise HTTPException(429, "Too many failed attempts. Try again in a few minutes.")
        if not await asyncio.to_thread(check_password, body.current, acc.pw_hash):
            state.login_failures.allow(key)
            raise HTTPException(401, "Current password is wrong.")
        problem = password_problem(body.new, acc.username)
        if problem:
            raise HTTPException(422, problem)
        # Using the current second would leave other tokens issued in that second valid.
        # Move the cutoff past the previous issuance second (and past any prior cutoff).
        now = max(int(time.time()) + 1, acc.sessions_after + 1)
        await state.db.set_password(gid, await asyncio.to_thread(hash_password, body.new), now)
        state.sessions_after[gid] = now
        return {"token": sign_token(settings.secret, gid, now)}

    # ---------- friends (accounts only) ----------
    async def account_of(request: Request) -> str:
        gid = await bearer_guest(request)
        if not state.friend_limiter.allow(client_ip(request)):
            raise HTTPException(429, "Too many requests. Wait a moment.")
        if await state.db.get_account(gid) is None:
            raise HTTPException(403, "Friends need an account: sign in or create one first.")
        return gid

    @app.get("/api/friends")
    async def friends_list(request: Request) -> dict[str, Any]:
        gid = await account_of(request)
        out: dict[str, list[dict[str, Any]]] = {"friends": [], "incoming": [], "outgoing": []}
        for f in await state.db.friends(gid):
            entry = {"username": f["username"], "level": f["level"]}
            if f["status"] == "ok":
                # only accepted friends see where you are playing
                entry["presence"] = state.rooms.presence(f["id"])
                out["friends"].append(entry)
            else:
                out["incoming" if f["status"] == "in" else "outgoing"].append(entry)
        out["friends"].sort(key=lambda e: (e["presence"] is None, e["username"].lower()))
        return out

    @app.post("/api/friends/request")
    async def friends_request(body: FriendName, request: Request) -> dict[str, str]:
        gid = await account_of(request)
        result = await state.db.friend_request(gid, body.username)
        errors = {
            "not_found": (404, "No account with that username."),
            "self": (422, "That is you."),
            "already": (409, "You are already friends."),
            "pending": (409, "A request is already waiting."),
            "limit": (409, "Friend list full (100 friends, 20 pending requests)."),
        }
        if result in errors:
            code, msg = errors[result]
            raise HTTPException(code, msg)
        return {"result": result}

    @app.post("/api/friends/accept")
    async def friends_accept(body: FriendName, request: Request) -> dict[str, bool]:
        gid = await account_of(request)
        result = await state.db.friend_accept(gid, body.username)
        if result == "limit":
            raise HTTPException(409, "Friend list full (100 friends).")
        if not result:
            raise HTTPException(404, "No request from that player.")
        return {"ok": True}

    @app.post("/api/friends/remove")
    async def friends_remove(body: FriendName, request: Request) -> dict[str, bool]:
        gid = await account_of(request)
        if not await state.db.friend_remove(gid, body.username):
            raise HTTPException(404, "Not on your list.")
        return {"ok": True}

    @app.get("/api/leaderboard")
    async def leaderboard(period: str = "season", authorization: str | None = Header(default=None)) -> dict[str, Any]:
        """Top Quick Play runs for a period: ``season`` (this month's season), ``last`` (the previous season's
        final standings), ``day``, ``week`` or ``all``. With a bearer token, also the caller's own place."""
        now = dt.datetime.now(dt.UTC)
        until: dt.datetime | None = None
        info: dict[str, Any] | None = None
        if period in ("season", "last"):
            n = season_number(now) - (1 if period == "last" else 0)
            if n < 1:
                return {"period": period, "season": None, "entries": [], "you": None}
            sn = season(n, now)
            since, until, info = sn["start"], sn["end"], public(sn)
        elif period in ("day", "week"):
            since = now - dt.timedelta(days=1 if period == "day" else 7)
        elif period == "all":
            since = None
        else:
            raise HTTPException(422, "Unknown period.")
        you = None
        gid = await state.check_token(authorization[7:] if authorization and authorization.startswith("Bearer ") else None)
        if gid is not None:
            you = await state.db.rank_of(gid, since, until)
        return {"period": period, "season": info, "entries": await state.db.leaderboard(since, until), "you": you}

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "ok": True,
            "version": app.version,
            "protocol": PROTOCOL_VERSION,
            "rooms": len(state.rooms.rooms),
            "players": sum(r.humans for r in state.rooms.rooms.values()),
        }

    @app.get("/metrics", response_class=PlainTextResponse, include_in_schema=False)
    async def metrics_endpoint(authorization: str | None = Header(default=None)) -> PlainTextResponse:
        if settings.metrics_token:
            if not metrics.authorized(settings.metrics_token, authorization):
                return PlainTextResponse("unauthorized", status_code=401, headers={"WWW-Authenticate": "Bearer"})
        elif settings.is_production:
            # no token configured: never expose server internals on a public deployment
            raise HTTPException(404, "Not Found")
        body = metrics.render(state.rooms.rooms.values(), state.started, round(DT * 1000, 3), app.version)
        return PlainTextResponse(body, media_type="text/plain; version=0.0.4; charset=utf-8")

    # ---------------- game socket ----------------
    @app.websocket("/ws")
    async def game_socket(ws: WebSocket) -> None:
        origin = ws.headers.get("origin")
        if "*" not in settings.origins and origin is not None and origin not in settings.origins:
            metrics.inc("neurosnake_rejected_total")
            await ws.close(code=4003, reason="origin not allowed")
            return
        ip = client_ip(ws)
        if state.conns_per_ip[ip] >= settings.max_conns_per_ip:
            metrics.inc("neurosnake_rejected_total")
            await ws.close(code=4029, reason="too many connections")
            return
        state.conns_per_ip[ip] += 1
        metrics.inc("neurosnake_connections_total")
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
        guest_id = await state.check_token(hello.token)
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

        outbox = Outbox(ws.send_text, ws.send_bytes)
        outbox.kick = lambda: asyncio.get_running_loop().create_task(_kick(ws))
        old = room.players.get(guest_id)
        if old is not None and old.outbox is not None:
            old.outbox.kick()
        skin = await state.skin_for(guest_id, hello.skin)
        # Another connection may have taken the last slot during the database lookup.
        if room.closed or (guest_id not in room.players and not room.has_room()):
            await _error(ws, "room_full", "That arena is no longer available.")
            return
        state.rooms.leave_other_rooms(guest_id, room)
        player = room.join(guest_id, hello.name, skin, outbox, hello.vw, hello.vh, hello.cls)
        player.binary = hello.bin == 1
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
                metrics.inc("neurosnake_invalid_messages_total")
                player.abuse += 5
                if player.abuse > 50:
                    await _error(ws, "protocol", "Too many invalid messages.", 1008)
                    return False
                continue
            if isinstance(msg, Input):
                if player.input_bucket.allow():
                    room.set_input(player, msg.a, msg.b, msg.x, msg.m, msg.q)
                else:
                    player.abuse += 1
                    if player.abuse > 400:
                        await _error(ws, "flood", "Too many messages.", 1008)
                        return False
            elif isinstance(msg, Spawn):
                room.respawn(player, msg.name, await state.skin_for(player.guest_id, msg.skin), msg.cls)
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
