import json
import re
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app import metrics
from app.main import create_app
from app.settings import Settings
from tests.helpers import SECRET

SAMPLE = re.compile(r'^([a-z_]+)(\{[a-z]+="[^"]*"\})? (-?[0-9.e+]+)$')


def parse(text: str) -> dict[str, float]:
    """Checks the exposition format the way Prometheus would: every sample typed, no series twice."""
    typed: set[str] = set()
    series: dict[str, float] = {}
    for line in text.strip().split("\n"):
        if line.startswith("# TYPE "):
            typed.add(line.split()[2])
            continue
        if line.startswith("# HELP "):
            continue
        m = SAMPLE.match(line)
        assert m, f"bad sample line: {line!r}"
        name, labels, v = m.group(1), m.group(2) or "", float(m.group(3))
        assert name in typed, f"{name} has no TYPE line"
        key = name + labels
        assert key not in series, f"duplicate series {key}"
        series[key] = v
    return series


def app_client(tmp_path, **kw) -> TestClient:
    settings = Settings(secret=SECRET, database_url=f"sqlite+aiosqlite:///{tmp_path / 'm.db'}", **kw)
    return TestClient(create_app(settings))


def test_one_series_per_mode_and_no_arena_codes():
    # two Quick Play arenas used to produce the same tick_ms series twice, which Prometheus rejects
    rooms = [
        SimpleNamespace(mode="quick", tick_ms=3.0, humans=4, code="QAAAAA"),
        SimpleNamespace(mode="quick", tick_ms=7.5, humans=2, code="QBBBBB"),
        SimpleNamespace(mode="private", tick_ms=1.0, humans=1, code="SECRET"),
    ]
    text = metrics.render(rooms, started=0, tick_budget_ms=50, version="t")
    s = parse(text)
    assert s['neurosnake_rooms{mode="quick"}'] == 2 and s['neurosnake_rooms{mode="private"}'] == 1
    assert s['neurosnake_players{mode="quick"}'] == 6
    assert s['neurosnake_tick_ms_max{mode="quick"}'] == 7.5
    assert s["neurosnake_tick_budget_ms"] == 50
    assert "SECRET" not in text and "QAAAAA" not in text


def test_counters_move_with_real_traffic(client):
    before = parse(client.get("/metrics").text)
    tok = client.post("/api/guest", json={"name": "Metrics"}).json()["token"]
    with client.websocket_connect("/ws") as ws:
        ws.send_text(json.dumps({"t": "hello", "token": tok, "name": "Metrics", "mode": "quick"}))
        ws.receive_text()
        ws.send_text('{"t":"in","a":"not a number"}')
        ws.send_text(json.dumps({"t": "ping", "c": 1}))
        while json.loads(ws.receive_text()).get("t") != "pong":
            pass
        during = parse(client.get("/metrics").text)
        ws.send_text(json.dumps({"t": "leave"}))
    after = parse(client.get("/metrics").text)
    assert during['neurosnake_players{mode="quick"}'] >= 1 and during['neurosnake_rooms{mode="quick"}'] >= 1
    assert after["neurosnake_connections_total"] == before["neurosnake_connections_total"] + 1
    assert after["neurosnake_invalid_messages_total"] == before["neurosnake_invalid_messages_total"] + 1
    assert after['neurosnake_http_requests_total{status="2xx"}'] >= before['neurosnake_http_requests_total{status="2xx"}'] + 2
    client.get("/api/me")  # no token: 401
    assert (
        parse(client.get("/metrics").text)['neurosnake_http_requests_total{status="4xx"}']
        > before['neurosnake_http_requests_total{status="4xx"}']
    )


def test_scrape_token_and_production_default(tmp_path):
    with app_client(tmp_path, metrics_token="scrape-me") as c:
        assert c.get("/metrics").status_code == 401
        assert c.get("/metrics", headers={"Authorization": "Bearer wrong"}).status_code == 401
        r = c.get("/metrics", headers={"Authorization": "Bearer scrape-me"})
        assert r.status_code == 200 and r.headers["content-type"].startswith("text/plain; version=0.0.4")
    # production without a token: metrics are not served at all
    with app_client(tmp_path, env="production") as c:
        assert c.get("/metrics").status_code == 404
        assert c.get("/api/health").status_code == 200
