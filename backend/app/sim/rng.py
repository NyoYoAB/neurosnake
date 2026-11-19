"""mulberry32, bit-for-bit identical to ``frontend/src/game/sim/rng.ts``."""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import TypeVar

T = TypeVar("T")
_M = 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    return (a * b) & _M


class Rng:
    def __init__(self, seed: int) -> None:
        self.s = seed & _M

    def next(self) -> float:
        self.s = (self.s + 0x6D2B79F5) & _M
        t = self.s
        t = _imul(t ^ (t >> 15), t | 1)
        t ^= (t + _imul(t ^ (t >> 7), t | 61)) & _M
        return ((t ^ (t >> 14)) & _M) / 4294967296

    def range(self, a: float, b: float) -> float:
        return a + (b - a) * self.next()

    def int(self, a: int, b: int) -> int:
        return math.floor(self.range(a, b + 1))

    def pick(self, arr: Sequence[T]) -> T:
        return arr[math.floor(self.next() * len(arr))]


def wrap_angle(a: float) -> float:
    while a > math.pi:
        a -= math.pi * 2
    while a < -math.pi:
        a += math.pi * 2
    return a
