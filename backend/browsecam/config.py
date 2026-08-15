"""Runtime configuration.

All settings are read from environment variables prefixed with ``BROWSECAM_``.
A plain dataclass is used (instead of pydantic-settings) so that configuration
stays trivially testable and dependency free.
"""

from __future__ import annotations

import ipaddress
import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

ENV_PREFIX = "BROWSECAM_"

AnalysisMode = Literal["off", "size", "pixel"]
ANALYSIS_MODES: tuple[str, ...] = ("off", "size", "pixel")

#: Networks that are always considered "same LAN" unless overridden.
DEFAULT_ALLOWED_CIDRS: tuple[str, ...] = (
    "127.0.0.0/8",  # loopback
    "::1/128",
    "10.0.0.0/8",  # RFC1918
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",  # link-local
    "fe80::/10",
    "fc00::/7",  # unique local
)


class ConfigError(ValueError):
    """Raised when an environment variable holds an unusable value."""


def _env(name: str, default: str | None = None) -> str | None:
    raw = os.environ.get(ENV_PREFIX + name)
    if raw is None:
        return default
    raw = raw.strip()
    return raw if raw else default


def _env_int(name: str, default: int, *, minimum: int | None = None, maximum: int | None = None) -> int:
    raw = _env(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as exc:  # pragma: no cover - message is what matters
        raise ConfigError(f"{ENV_PREFIX}{name} must be an integer, got {raw!r}") from exc
    if minimum is not None and value < minimum:
        raise ConfigError(f"{ENV_PREFIX}{name} must be >= {minimum}")
    if maximum is not None and value > maximum:
        raise ConfigError(f"{ENV_PREFIX}{name} must be <= {maximum}")
    return value


def _env_float(name: str, default: float, *, minimum: float | None = None) -> float:
    raw = _env(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ConfigError(f"{ENV_PREFIX}{name} must be a number, got {raw!r}") from exc
    if minimum is not None and value < minimum:
        raise ConfigError(f"{ENV_PREFIX}{name} must be >= {minimum}")
    return value


def _env_bool(name: str, default: bool) -> bool:
    raw = _env(name)
    if raw is None:
        return default
    lowered = raw.lower()
    if lowered in {"1", "true", "yes", "on"}:
        return True
    if lowered in {"0", "false", "no", "off"}:
        return False
    raise ConfigError(f"{ENV_PREFIX}{name} must be a boolean-ish value, got {raw!r}")


def parse_cidrs(raw: str) -> list[ipaddress.IPv4Network | ipaddress.IPv6Network]:
    """Parse a comma separated CIDR list into network objects."""
    networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for chunk in raw.split(","):
        item = chunk.strip()
        if not item:
            continue
        try:
            networks.append(ipaddress.ip_network(item, strict=False))
        except ValueError as exc:
            raise ConfigError(f"invalid CIDR {item!r}") from exc
    return networks


@dataclass(frozen=True)
class Settings:
    """Immutable application settings."""

    host: str = "0.0.0.0"
    port: int = 8443

    #: Client networks allowed to reach the app at all.
    allowed_networks: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = field(
        default_factory=lambda: tuple(ipaddress.ip_network(c) for c in DEFAULT_ALLOWED_CIDRS)
    )
    #: Set to False only for tests / reverse-proxy setups you fully control.
    enforce_lan_only: bool = True
    #: Trust ``X-Forwarded-For`` (only enable behind a proxy you own).
    trust_forwarded_for: bool = False

    #: Shared passphrase. Empty string disables the login step (LAN-only still applies).
    passphrase: str = ""
    secret_key: str = field(default_factory=lambda: secrets.token_urlsafe(32), repr=False)
    session_ttl_seconds: int = 12 * 60 * 60
    cookie_secure: bool = True

    #: Media relay limits.
    max_fps: int = 15
    max_frame_bytes: int = 512 * 1024
    max_cameras: int = 8
    max_viewers: int = 24
    max_connections_per_ip: int = 6
    outbound_queue_size: int = 2

    #: Allow viewers to send control commands to cameras.
    allow_remote_control: bool = True

    #: Frame analysis (motion detection etc.).
    analysis_mode: AnalysisMode = "off"
    analysis_interval: float = 0.5
    motion_threshold: float = 0.06

    #: Login brute-force protection.
    login_attempts: int = 10
    login_window_seconds: int = 300

    tls_certfile: Path | None = None
    tls_keyfile: Path | None = None

    static_dir: Path | None = None
    log_level: str = "info"

    @property
    def auth_required(self) -> bool:
        return bool(self.passphrase)

    @property
    def tls_enabled(self) -> bool:
        return self.tls_certfile is not None and self.tls_keyfile is not None

    def public_config(self) -> dict[str, object]:
        """Non-secret settings handed to the browser client."""
        return {
            "maxFps": self.max_fps,
            "maxFrameBytes": self.max_frame_bytes,
            "maxCameras": self.max_cameras,
            "maxViewers": self.max_viewers,
            "allowRemoteControl": self.allow_remote_control,
            "analysisMode": self.analysis_mode,
            "authRequired": self.auth_required,
            "version": _version(),
        }


def _version() -> str:
    from browsecam import __version__

    return __version__


def _path(name: str) -> Path | None:
    raw = _env(name)
    return Path(raw).expanduser() if raw else None


def load_settings() -> Settings:
    """Build :class:`Settings` from the process environment."""
    cidr_raw = _env("ALLOWED_CIDRS")
    if cidr_raw:
        networks = tuple(parse_cidrs(cidr_raw))
        if not networks:
            raise ConfigError(f"{ENV_PREFIX}ALLOWED_CIDRS did not contain any network")
    else:
        networks = tuple(ipaddress.ip_network(c) for c in DEFAULT_ALLOWED_CIDRS)

    analysis = (_env("ANALYSIS", "off") or "off").lower()
    if analysis not in ANALYSIS_MODES:
        raise ConfigError(f"{ENV_PREFIX}ANALYSIS must be one of {ANALYSIS_MODES}, got {analysis!r}")

    static_dir = _path("STATIC_DIR")
    if static_dir is None:
        bundled = Path(__file__).resolve().parent / "static"
        static_dir = bundled if bundled.is_dir() else None

    return Settings(
        host=_env("HOST", "0.0.0.0") or "0.0.0.0",
        port=_env_int("PORT", 8443, minimum=1, maximum=65535),
        allowed_networks=networks,
        enforce_lan_only=_env_bool("ENFORCE_LAN_ONLY", True),
        trust_forwarded_for=_env_bool("TRUST_FORWARDED_FOR", False),
        passphrase=_env("PASSPHRASE", "") or "",
        secret_key=_env("SECRET_KEY") or secrets.token_urlsafe(32),
        session_ttl_seconds=_env_int("SESSION_TTL", 12 * 60 * 60, minimum=60),
        cookie_secure=_env_bool("COOKIE_SECURE", True),
        max_fps=_env_int("MAX_FPS", 15, minimum=1, maximum=60),
        max_frame_bytes=_env_int("MAX_FRAME_BYTES", 512 * 1024, minimum=1024),
        max_cameras=_env_int("MAX_CAMERAS", 8, minimum=1),
        max_viewers=_env_int("MAX_VIEWERS", 24, minimum=1),
        max_connections_per_ip=_env_int("MAX_CONNECTIONS_PER_IP", 6, minimum=1),
        outbound_queue_size=_env_int("OUTBOUND_QUEUE", 2, minimum=1, maximum=64),
        allow_remote_control=_env_bool("ALLOW_REMOTE_CONTROL", True),
        analysis_mode=analysis,  # type: ignore[arg-type]
        analysis_interval=_env_float("ANALYSIS_INTERVAL", 0.5, minimum=0.02),
        motion_threshold=_env_float("MOTION_THRESHOLD", 0.06, minimum=0.0),
        login_attempts=_env_int("LOGIN_ATTEMPTS", 10, minimum=1),
        login_window_seconds=_env_int("LOGIN_WINDOW", 300, minimum=1),
        tls_certfile=_path("TLS_CERT"),
        tls_keyfile=_path("TLS_KEY"),
        static_dir=static_dir,
        log_level=(_env("LOG_LEVEL", "info") or "info").lower(),
    )
