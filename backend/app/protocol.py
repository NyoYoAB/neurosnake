"""Client → server messages, validated with Pydantic. Anything else closes the socket."""

from __future__ import annotations

import math
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator

MAX_MESSAGE_BYTES = 512


class _Msg(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=False)


class Hello(_Msg):
    t: Literal["hello"]
    token: str = Field(max_length=200)
    name: str = Field(default="", max_length=64)
    skin: int = Field(default=0, ge=0, le=63)
    cls: int = Field(default=0, ge=0, le=4)
    mode: Literal["quick", "private"] = "quick"
    code: str | None = Field(default=None, max_length=12)
    #: half-size of the client's visible area in world units
    vw: float = Field(default=1200, ge=200, le=4000)
    vh: float = Field(default=900, ge=200, le=4000)
    #: protocol version the client speaks
    v: int = 1
    #: 1: send snapshots as binary frames (see snapcodec.py)
    bin: int = Field(default=0, ge=0, le=1)


class Input(_Msg):
    t: Literal["in"]
    a: float = Field(ge=-10, le=10)
    b: bool = False
    #: use the class ability
    x: bool = False
    #: use the held mutation
    m: bool = False
    #: the client's tick number for this input (echoed back for client-side prediction)
    q: int | None = Field(default=None, ge=0, le=2**31)

    @field_validator("a")
    @classmethod
    def finite(cls, v: float) -> float:
        if not math.isfinite(v):
            raise ValueError("angle must be finite")
        return v


class Spawn(_Msg):
    t: Literal["spawn"]
    name: str = Field(default="", max_length=64)
    skin: int = Field(default=0, ge=0, le=63)
    cls: int = Field(default=0, ge=0, le=4)


class PickUpgrade(_Msg):
    """Choose one of the evolution upgrades currently offered."""

    t: Literal["up"]
    i: int = Field(ge=0, le=5)


class View(_Msg):
    t: Literal["view"]
    vw: float = Field(ge=200, le=4000)
    vh: float = Field(ge=200, le=4000)


class Ping(_Msg):
    t: Literal["ping"]
    c: float


class Leave(_Msg):
    t: Literal["leave"]


ClientMessage = Annotated[Hello | Input | Spawn | PickUpgrade | View | Ping | Leave, Field(discriminator="t")]
client_message = TypeAdapter(ClientMessage)

PROTOCOL_VERSION = 1
