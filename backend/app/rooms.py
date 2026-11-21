"""Room registry: Quick Play matchmaking and Private Arena codes."""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
import time
from typing import Any

from .room import ResultFn, Room
from .security import new_room_code
from .settings import Settings

log = logging.getLogger("neurosnake.rooms")


class RoomError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class RoomManager:
    def __init__(self, settings: Settings, on_result: ResultFn | None = None) -> None:
        self.settings = settings
        self.on_result = on_result
        self.rooms: dict[str, Room] = {}
        self._reaper: asyncio.Task[None] | None = None

    def _create(self, mode: str) -> Room:
        if len(self.rooms) >= self.settings.max_rooms:
            raise RoomError("full", "The server is full right now. Try again in a minute.")
        code = new_room_code()
        while code in self.rooms:
            code = new_room_code()
        st = self.settings
        if mode == "quick":
            room = Room(
                code, "quick", st.quick_room_humans, st.quick_room_snakes, 4, secrets.randbits(32), self.on_result, st.reconnect_grace_s
            )
        else:
            room = Room(
                code,
                "private",
                st.private_room_humans,
                st.private_room_bots,
                st.private_room_bots,
                secrets.randbits(32),
                self.on_result,
                st.reconnect_grace_s,
            )
        self.rooms[code] = room
        room.task = asyncio.get_running_loop().create_task(room.run(), name=f"room-{code}")
        log.info("room %s (%s) created", code, mode)
        return room

    def create_private(self) -> Room:
        return self._create("private")

    def find_for(self, guest_id: str, mode: str, code: str | None) -> Room:
        # a reconnecting guest goes back to the room that still holds their snake
        for room in self.rooms.values():
            if (
                not room.closed
                and guest_id in room.players
                and (mode == room.mode)
                and (code is None or code.upper() == room.code)
            ):
                return room
        if mode == "private":
            room = self.rooms.get((code or "").upper())
            if room is None or room.closed or room.mode != "private":
                raise RoomError("no_room", "That arena code does not exist (or the arena has closed).")
            if not room.has_room():
                raise RoomError("room_full", "That arena is full.")
            return room
        # quick play with a code: join that arena (e.g. following a friend) when it still has space
        if code:
            room = self.rooms.get(code.upper())
            if room is not None and room.mode == "quick" and not room.closed and room.has_room():
                return room
        # quick play: fill the busiest room that still has space, so matches feel alive
        best: Room | None = None
        for room in self.rooms.values():
            if room.mode == "quick" and not room.closed and room.has_room():
                if best is None or room.humans > best.humans:
                    best = room
        return best or self._create("quick")

    def leave_other_rooms(self, guest_id: str, joining: Room) -> None:
        """Keep one guest identity in only one arena when explicitly switching rooms."""
        for room in self.rooms.values():
            if room is joining:
                continue
            player = room.players.get(guest_id)
            if player is None:
                continue
            old = player.outbox
            room.leave(player)
            player.outbox = None
            if old is not None:
                old.kick()

    def presence(self, guest_id: str) -> dict[str, str] | None:
        """Where this player is connected right now (mode and arena code), or None when offline."""
        for room in self.rooms.values():
            p = room.players.get(guest_id)
            if p is not None and p.outbox is not None and not room.closed:
                return {"mode": room.mode, "code": room.code}
        return None

    def notify(self, guest_id: str, msg: dict[str, Any]) -> None:
        """Sends a message to a player wherever they are connected (e.g. rewards decided after a life)."""
        data = json.dumps(msg, separators=(",", ":"))
        for room in self.rooms.values():
            p = room.players.get(guest_id)
            if p is not None and p.outbox is not None:
                p.outbox.push(data)

    def start(self) -> None:
        self._reaper = asyncio.get_running_loop().create_task(self._reap(), name="room-reaper")

    async def _reap(self) -> None:
        while True:
            await asyncio.sleep(5)
            now = time.monotonic()
            for code, room in list(self.rooms.items()):
                idle = room.empty_since is not None and not room.players
                ttl = self.settings.private_room_ttl_s if room.mode == "private" else 30.0
                if room.closed or (idle and now - (room.empty_since or now) > ttl):
                    await self.close(code)

    async def close(self, code: str) -> None:
        room = self.rooms.pop(code, None)
        if room is None:
            return
        room.closed = True
        if room.task is not None:
            room.task.cancel()
            try:
                await room.task
            except asyncio.CancelledError:
                pass
        log.info("room %s closed", code)

    async def shutdown(self) -> None:
        if self._reaper is not None:
            self._reaper.cancel()
        for code in list(self.rooms):
            await self.close(code)
