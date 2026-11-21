"""Guest tokens, input sanitizing and rate limiting."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import re
import secrets
import time
import unicodedata
from dataclasses import dataclass, field

TOKEN_TTL_S = 60 * 60 * 24 * 90  # guest identities last 90 days

_ALLOWED = re.compile(r"[^\w .\-'!?#*+]", re.UNICODE)


def clean_name(raw: str, fallback: str = "Serpent") -> str:
    """Printable, single-line, at most 16 characters. Never trusted for HTML (React escapes it)."""
    s = unicodedata.normalize("NFKC", raw or "")
    s = "".join(ch for ch in s if unicodedata.category(ch)[0] not in ("C", "Z") or ch == " ")
    s = _ALLOWED.sub("", s)
    s = re.sub(r"\s+", " ", s).strip()[:16].strip()
    return s or fallback


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def new_guest_id() -> str:
    return secrets.token_hex(8)


def sign_token(secret: str, guest_id: str, now: float | None = None) -> str:
    issued = int(now if now is not None else time.time())
    payload = f"{guest_id}.{issued}"
    mac = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()[:18]
    return f"{_b64(payload.encode())}.{_b64(mac)}"


def verify_token(secret: str, token: str, now: float | None = None) -> str | None:
    """Returns the guest id, or None if the token is malformed, forged or expired."""
    v = verify_token_issued(secret, token, now)
    return v[0] if v else None


def verify_token_issued(secret: str, token: str, now: float | None = None) -> tuple[str, int] | None:
    """Like verify_token, also returning when the token was issued (to honour account session revocation)."""
    if not token or len(token) > 200:
        return None
    try:
        p64, m64 = token.split(".")
        payload = _unb64(p64).decode()
        mac = _unb64(m64)
        guest_id, issued_s = payload.split(".")
        issued = int(issued_s)
    except (ValueError, UnicodeDecodeError, binascii.Error):
        return None
    expected = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()[:18]
    if not hmac.compare_digest(mac, expected):
        return None
    t = now if now is not None else time.time()
    if issued > t + 60 or t - issued > TOKEN_TTL_S:
        return None
    if not re.fullmatch(r"[0-9a-f]{16}", guest_id):
        return None
    return guest_id, issued


@dataclass
class TokenBucket:
    """Classic token bucket: ``rate`` tokens per second, up to ``burst``."""

    rate: float
    burst: float
    tokens: float = -1
    stamp: float = field(default_factory=time.monotonic)

    def allow(self, cost: float = 1.0, now: float | None = None) -> bool:
        t = now if now is not None else time.monotonic()
        if self.tokens < 0:
            self.tokens = self.burst
        self.tokens = min(self.burst, self.tokens + (t - self.stamp) * self.rate)
        self.stamp = t
        if self.tokens >= cost:
            self.tokens -= cost
            return True
        return False


class IpLimiter:
    """Per-IP buckets for HTTP endpoints, with crude memory bounding."""

    def __init__(self, rate: float, burst: float, max_keys: int = 10000) -> None:
        self.rate, self.burst, self.max_keys = rate, burst, max_keys
        self.buckets: dict[str, TokenBucket] = {}

    def allow(self, key: str) -> bool:
        b = self.buckets.get(key)
        if b is None:
            if len(self.buckets) >= self.max_keys:
                self.buckets.clear()
            b = self.buckets[key] = TokenBucket(self.rate, self.burst)
        return b.allow()

    def blocked(self, key: str) -> bool:
        """True when the key's bucket is empty (does not spend a token)."""
        b = self.buckets.get(key)
        if b is None:
            return False
        b.allow(cost=0)  # refill only
        return b.tokens < 1


ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O/1/I


def new_room_code() -> str:
    return "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(6))


def valid_room_code(code: str) -> bool:
    return len(code) == 6 and all(c in ROOM_CODE_ALPHABET for c in code)


# ---------------- accounts ----------------

_USERNAME = re.compile(r"[A-Za-z0-9_-]{3,16}")
#: scrypt cost: 16 MiB and roughly 50 ms per hash (callers run it off the event loop)
_SCRYPT_N, _SCRYPT_R, _SCRYPT_P = 2**14, 8, 1


def valid_username(name: str) -> bool:
    return bool(_USERNAME.fullmatch(name or ""))


def password_problem(password: str, username: str) -> str | None:
    """A reason the password is unacceptable, or None."""
    if len(password) < 8:
        return "Password must be at least 8 characters."
    if len(password) > 128:
        return "Password must be at most 128 characters."
    if password.lower() == username.lower():
        return "Password must differ from the username."
    return None


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=32)
    return "$".join(("scrypt", str(_SCRYPT_N), str(_SCRYPT_R), str(_SCRYPT_P), _b64(salt), _b64(digest)))


def check_password(password: str, stored: str) -> bool:
    try:
        kind, n, r, p, salt, digest = stored.split("$")
        if kind != "scrypt":
            return False
        got = hashlib.scrypt(password.encode(), salt=_unb64(salt), n=int(n), r=int(r), p=int(p), dklen=32)
        expected = _unb64(digest)
    except (ValueError, TypeError, binascii.Error):
        return False
    return hmac.compare_digest(got, expected)


#: compared against when a username does not exist, so a miss costs as much time as a wrong password
DUMMY_HASH = hash_password(secrets.token_hex(8))
