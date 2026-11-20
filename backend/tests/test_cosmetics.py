import json
import re
from pathlib import Path

from app.cosmetics import UNLOCKS, allowed_skin, owned_skins
from app.db import Unlock
from app.room import Room
from app.sim.skins import BASE_SKINS, FOOD_COLORS, SKIN_COLORS, SKIN_COUNT
from tests.helpers import guest
from tests.test_server import recv_until

TS = Path(__file__).resolve().parents[2] / "frontend" / "src" / "game" / "sim" / "skins.ts"


def test_skin_palettes_match_the_client():
    ts = [
        [int(c, 16) for c in re.findall(r"0x([0-9a-fA-F]+)", m)]
        for m in re.findall(r"colors: \[([^\]]*)\]", TS.read_text(encoding="utf-8"))
    ]
    assert ts == SKIN_COLORS
    assert BASE_SKINS == 10 and SKIN_COUNT == BASE_SKINS + len(UNLOCKS)
    assert sorted(u["skin"] for u in UNLOCKS) == list(range(BASE_SKINS, SKIN_COUNT))


def test_unlock_rules():
    base = list(range(BASE_SKINS))
    assert owned_skins(1, []) == base
    assert owned_skins(3, []) == [*base, 10]
    assert owned_skins(10, []) == [*base, 10, 11, 12]
    assert owned_skins(1, ["crowned", "heavyweight"]) == [*base, 13, 15]
    owned = owned_skins(1, [])
    assert allowed_skin(4, owned) == 4
    assert allowed_skin(15, owned) == 0  # not earned: the default instead
    assert allowed_skin(15, owned_skins(1, ["crowned"])) == 15
    assert allowed_skin(63, list(range(64))) == 0  # no such skin


def test_bots_and_food_never_use_unlockable_skins():
    r = Room("ABCDEF", "quick", 24, 30, 30, 11)
    for _ in range(40):
        r._step()
    assert r.world.snakes and all(s.skin < BASE_SKINS for s in r.world.snakes if s.is_bot)
    assert set(FOOD_COLORS) == {c[0] for c in SKIN_COLORS[:BASE_SKINS]}
    base_colours = {c for colours in SKIN_COLORS[:BASE_SKINS] for c in colours}
    assert all(f.color in base_colours for f in r.world.food.values() if f.kind == 0)


def _my_skin(ws, me):
    snap = recv_until(ws, lambda m: m.get("t") == "s" and any(n["id"] == me for n in m.get("nw", [])))
    return next(n for n in snap["nw"] if n["id"] == me)["sk"]


def test_server_only_lets_players_wear_skins_they_earned(client):
    tok = guest(client, "Shiny")
    hello = {"t": "hello", "token": tok, "name": "Shiny", "skin": 15, "cls": 0, "mode": "quick"}
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps(hello))
        me = json.loads(ws.receive_text())["you"]
        assert _my_skin(ws, me) == 0  # Crown of Ash is not earned yet
        ws.send_text(json.dumps({"t": "leave"}))

    db = client.app.state.ns.db

    async def grant():
        from sqlalchemy import select

        from app.db import Guest

        async with db.writing() as s:
            g = (await s.execute(select(Guest).where(Guest.name == "Shiny"))).scalars().first()
            s.add(Unlock(guest_id=g.id, key="crowned"))
            await s.commit()

    client.portal.call(grant)
    prof = client.get("/api/me", headers={"Authorization": f"Bearer {tok}"}).json()
    assert 15 in prof["skins"] and 14 not in prof["skins"]
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps(hello))
        me = json.loads(ws.receive_text())["you"]
        assert _my_skin(ws, me) == 15
        ws.send_text(json.dumps({"t": "leave"}))
