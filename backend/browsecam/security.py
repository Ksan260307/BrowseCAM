"""Security primitives: LAN gating, signed sessions, rate limiting, headers."""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import time
from collections import defaultdict, deque
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from urllib.parse import urlsplit

IPNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network
IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address


# --------------------------------------------------------------------------- #
# Network gating
# --------------------------------------------------------------------------- #
def parse_ip(raw: str | None) -> IPAddress | None:
    """Parse a client address, tolerating ``[::1]`` and ``addr%zone`` forms."""
    if not raw:
        return None
    value = raw.strip()
    if value.startswith("[") and value.endswith("]"):
        value = value[1:-1]
    if "%" in value:
        value = value.split("%", 1)[0]
    try:
        return ipaddress.ip_address(value)
    except ValueError:
        return None


def is_lan_address(ip: IPAddress) -> bool:
    """True for addresses that can only exist inside a local network."""
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(ip.is_private or ip.is_loopback or ip.is_link_local)


def ip_allowed(ip: IPAddress | None, networks: Sequence[IPNetwork]) -> bool:
    """True when ``ip`` falls inside one of the allowed networks."""
    if ip is None:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    for network in networks:
        if ip.version != network.version:
            continue
        if ip in network:
            return True
    return False


def client_ip(
    peer_host: str | None,
    forwarded_for: str | None = None,
    *,
    trust_forwarded_for: bool = False,
) -> IPAddress | None:
    """Resolve the effective client IP.

    ``X-Forwarded-For`` is deliberately ignored unless explicitly trusted --
    otherwise any LAN client could spoof its way past the network gate.
    """
    if trust_forwarded_for and forwarded_for:
        first = forwarded_for.split(",")[0]
        parsed = parse_ip(first)
        if parsed is not None:
            return parsed
    return parse_ip(peer_host)


def origin_allowed(origin: str | None, host_header: str | None) -> bool:
    """Cross-origin guard for WebSocket upgrades (WS ignores CORS)."""
    if not origin:
        # Native/non-browser clients omit Origin; browsers always send it.
        return True
    parts = urlsplit(origin)
    if not parts.netloc:
        return False
    if not host_header:
        return False
    return parts.netloc.lower() == host_header.strip().lower()


# --------------------------------------------------------------------------- #
# Signed session tokens
# --------------------------------------------------------------------------- #
class TokenError(Exception):
    """Raised when a session token is malformed, forged or expired."""


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64d(raw: str) -> bytes:
    padding = "=" * (-len(raw) % 4)
    return base64.urlsafe_b64decode(raw + padding)


def sign_token(secret: str, subject: str, ttl_seconds: int, *, now: float | None = None) -> str:
    """Create ``subject.expiry.signature`` using HMAC-SHA256."""
    if "." in subject:
        raise ValueError("subject must not contain '.'")
    expires = int((now if now is not None else time.time()) + ttl_seconds)
    payload = f"{_b64e(subject.encode())}.{expires}"
    signature = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()
    return f"{payload}.{_b64e(signature)}"


def verify_token(secret: str, token: str | None, *, now: float | None = None) -> str:
    """Return the token subject, or raise :class:`TokenError`."""
    if not token:
        raise TokenError("missing token")
    parts = token.split(".")
    if len(parts) != 3:
        raise TokenError("malformed token")
    subject_b64, expires_raw, signature_b64 = parts
    payload = f"{subject_b64}.{expires_raw}"
    expected = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest()
    try:
        provided = _b64d(signature_b64)
    except Exception as exc:
        raise TokenError("malformed signature") from exc
    if not hmac.compare_digest(expected, provided):
        raise TokenError("bad signature")
    try:
        expires = int(expires_raw)
    except ValueError as exc:
        raise TokenError("malformed expiry") from exc
    current = now if now is not None else time.time()
    if expires < current:
        raise TokenError("token expired")
    try:
        return _b64d(subject_b64).decode()
    except Exception as exc:
        raise TokenError("malformed subject") from exc


def check_passphrase(expected: str, provided: str) -> bool:
    """Constant-time passphrase comparison."""
    return hmac.compare_digest(expected.encode(), provided.encode())


# --------------------------------------------------------------------------- #
# Rate limiting
# --------------------------------------------------------------------------- #
@dataclass
class RateLimiter:
    """Sliding-window limiter keyed by an arbitrary string (usually an IP)."""

    limit: int
    window_seconds: float

    def __post_init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, key: str, *, now: float | None = None) -> bool:
        current = now if now is not None else time.monotonic()
        bucket = self._hits[key]
        cutoff = current - self.window_seconds
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        if len(bucket) >= self.limit:
            return False
        bucket.append(current)
        return True

    def retry_after(self, key: str, *, now: float | None = None) -> float:
        bucket = self._hits.get(key)
        if not bucket:
            return 0.0
        current = now if now is not None else time.monotonic()
        return max(0.0, bucket[0] + self.window_seconds - current)

    def reset(self, key: str | None = None) -> None:
        if key is None:
            self._hits.clear()
        else:
            self._hits.pop(key, None)


@dataclass
class FrameThrottle:
    """Per-connection frame pacing so one camera cannot flood the hub."""

    max_fps: int

    def __post_init__(self) -> None:
        self._last: float | None = None
        self.dropped = 0

    @property
    def min_interval(self) -> float:
        return 1.0 / float(self.max_fps)

    def accept(self, *, now: float | None = None) -> bool:
        current = now if now is not None else time.monotonic()
        # 20% slack keeps honest clients from being punished by timer jitter.
        if self._last is not None and current - self._last < self.min_interval * 0.8:
            self.dropped += 1
            return False
        self._last = current
        return True


# --------------------------------------------------------------------------- #
# HTTP hardening
# --------------------------------------------------------------------------- #
def security_headers(*, tls: bool) -> dict[str, str]:
    """Response headers applied to every HTTP response."""
    csp = "; ".join(
        (
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "media-src 'self' blob:",
            "font-src 'self' data:",
            "connect-src 'self'",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'self'",
            "frame-ancestors 'none'",
        )
    )
    headers = {
        "Content-Security-Policy": csp,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Permissions-Policy": "camera=(self), microphone=(self), geolocation=(), interest-cohort=()",
        "Cache-Control": "no-store",
    }
    if tls:
        headers["Strict-Transport-Security"] = "max-age=31536000"
    return headers


def redact(value: str, keep: int = 2) -> str:
    """Mask a secret for logging."""
    if len(value) <= keep:
        return "*" * len(value)
    return value[:keep] + "*" * (len(value) - keep)


def networks_summary(networks: Iterable[IPNetwork]) -> str:
    return ", ".join(str(n) for n in networks)
