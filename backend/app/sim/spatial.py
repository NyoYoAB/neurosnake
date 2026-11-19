"""Uniform-grid spatial indexes (mirrors ``spatial.ts``)."""

from __future__ import annotations

import math
from collections.abc import Iterator
from typing import Generic, TypeVar

T = TypeVar("T")


class SpatialHash(Generic[T]):
    """Rebuilt every tick; holds snake body samples."""

    def __init__(self, cell: float) -> None:
        self.cell = cell
        self.cells: dict[tuple[int, int], list[T]] = {}

    def clear(self) -> None:
        self.cells.clear()

    def insert(self, x: float, y: float, item: T) -> None:
        k = (math.floor(x / self.cell), math.floor(y / self.cell))
        lst = self.cells.get(k)
        if lst is None:
            self.cells[k] = [item]
        else:
            lst.append(item)

    def query(self, x: float, y: float, r: float) -> Iterator[T]:
        c = self.cell
        x0, x1 = math.floor((x - r) / c), math.floor((x + r) / c)
        y0, y1 = math.floor((y - r) / c), math.floor((y + r) / c)
        cells = self.cells
        for cx in range(x0, x1 + 1):
            for cy in range(y0, y1 + 1):
                lst = cells.get((cx, cy))
                if lst:
                    yield from lst


class IdGrid:
    """Grid of ids that supports removal (food)."""

    def __init__(self, cell: float) -> None:
        self.cell = cell
        self.cells: dict[tuple[int, int], set[int]] = {}

    def _key(self, x: float, y: float) -> tuple[int, int]:
        return (math.floor(x / self.cell), math.floor(y / self.cell))

    def add(self, id_: int, x: float, y: float) -> None:
        self.cells.setdefault(self._key(x, y), set()).add(id_)

    def remove(self, id_: int, x: float, y: float) -> None:
        s = self.cells.get(self._key(x, y))
        if s is not None:
            s.discard(id_)

    def query(self, x: float, y: float, r: float) -> list[int]:
        c = self.cell
        x0, x1 = math.floor((x - r) / c), math.floor((x + r) / c)
        y0, y1 = math.floor((y - r) / c), math.floor((y + r) / c)
        out: list[int] = []
        cells = self.cells
        for cx in range(x0, x1 + 1):
            for cy in range(y0, y1 + 1):
                s = cells.get((cx, cy))
                if s:
                    out.extend(s)
        return out
