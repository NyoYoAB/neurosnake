"""Prometheus metrics for the game server (text exposition format, no client library needed).

Counters live in one process-wide ``Counter`` so rooms, sockets and the HTTP layer can bump them without
holding references to each other. Values reset when the process restarts, which Prometheus handles
(``rate()`` and ``increase()`` treat a drop as a counter reset).
"""

from __future__ import annotations

import hmac
import time
from collections import Counter
from collections.abc import Iterable
from typing import Protocol

#: process-wide counters, keyed by (metric name, label string)
COUNTS: Counter[tuple[str, str]] = Counter()

COUNTER_HELP = {
    "neurosnake_connections_total": "Game sockets accepted.",
    "neurosnake_rejected_total": "Game sockets refused (foreign origin or too many from one IP).",
    "neurosnake_lives_recorded_total": "Lives stored in the database, by mode.",
    "neurosnake_record_errors_total": "Lives that could not be stored.",
    "neurosnake_tick_overruns_total": "Simulation ticks that took longer than the tick interval, by mode.",
    "neurosnake_outbox_overflows_total": "Times a slow client's send queue overflowed and was resynced.",
    "neurosnake_invalid_messages_total": "Malformed or invalid messages received on game sockets.",
    "neurosnake_http_requests_total": "HTTP responses, by status class.",
}

#: label sets reported from the start (as 0), so dashboards and rate() see each series before its first event
COUNTER_LABELS = {
    "neurosnake_lives_recorded_total": ['mode="quick"', 'mode="private"'],
    "neurosnake_tick_overruns_total": ['mode="quick"', 'mode="private"'],
    "neurosnake_http_requests_total": [f'status="{c}xx"' for c in range(1, 6)],
}


def inc(name: str, labels: str = "", by: int = 1) -> None:
    """Adds to a counter. ``labels`` is the inside of the braces, e.g. ``mode="quick"``."""
    COUNTS[(name, labels)] += by


def value(name: str, labels: str = "") -> int:
    return COUNTS[(name, labels)]


class RoomLike(Protocol):
    mode: str
    tick_ms: float

    @property
    def humans(self) -> int: ...


def authorized(token: str, authorization: str | None) -> bool:
    """Constant-time check of a ``Bearer`` header against the configured scrape token."""
    if not authorization or not authorization.startswith("Bearer "):
        return False
    return hmac.compare_digest(authorization[7:].encode(), token.encode())


def render(rooms: Iterable[RoomLike], started: float, tick_budget_ms: float, version: str) -> str:
    rooms = list(rooms)
    out: list[str] = []

    def gauge(name: str, help_: str, samples: list[tuple[str, float]]) -> None:
        out.append(f"# HELP {name} {help_}")
        out.append(f"# TYPE {name} gauge")
        for labels, v in samples:
            out.append(f"{name}{{{labels}}} {v:g}" if labels else f"{name} {v:g}")

    modes = ("quick", "private")
    by_mode = {m: [r for r in rooms if r.mode == m] for m in modes}
    gauge("neurosnake_info", "Build information.", [(f'version="{version}"', 1)])
    gauge("neurosnake_rooms", "Open arenas, by mode.", [(f'mode="{m}"', len(by_mode[m])) for m in modes])
    gauge("neurosnake_players", "Connected human players, by mode.", [(f'mode="{m}"', sum(r.humans for r in by_mode[m])) for m in modes])
    # one series per mode: per-room series would repeat labels (invalid) or leak private arena codes
    gauge(
        "neurosnake_tick_ms_max",
        "Slowest arena's smoothed simulation time per tick, by mode (0 when no arena is open).",
        [(f'mode="{m}"', round(max((r.tick_ms for r in by_mode[m]), default=0.0), 3)) for m in modes],
    )
    gauge("neurosnake_tick_budget_ms", "Time available per tick at the configured tick rate.", [("", tick_budget_ms)])
    gauge("neurosnake_uptime_seconds", "Seconds since the server started.", [("", round(time.time() - started))])

    for name, help_ in COUNTER_HELP.items():
        out.append(f"# HELP {name} {help_}")
        out.append(f"# TYPE {name} counter")
        labelled = {labels: 0 for labels in COUNTER_LABELS.get(name, [""])}
        labelled.update({labels: v for (n, labels), v in COUNTS.items() if n == name})
        samples = sorted(labelled.items())
        for labels, v in samples:
            out.append(f"{name}{{{labels}}} {v}" if labels else f"{name} {v}")
    return "\n".join(out) + "\n"
