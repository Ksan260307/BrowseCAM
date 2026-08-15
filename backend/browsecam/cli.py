"""Command line entry point (``browsecam`` / ``python -m browsecam``)."""

from __future__ import annotations

import argparse
import logging
import os
import secrets
import sys
from dataclasses import replace
from pathlib import Path

from . import __version__
from .app import create_app
from .config import ENV_PREFIX, Settings, load_settings
from .net import access_urls
from .security import networks_summary


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="browsecam",
        description="BrowseCAM - LAN-only browser surveillance camera hub",
    )
    parser.add_argument("--host", help="bind address (default 0.0.0.0)")
    parser.add_argument("--port", type=int, help="bind port (default 8443)")
    parser.add_argument("--passphrase", help="shared passphrase; omit to read BROWSECAM_PASSPHRASE")
    parser.add_argument(
        "--no-auth",
        action="store_true",
        help="disable the passphrase prompt (LAN restriction still applies)",
    )
    parser.add_argument(
        "--tls",
        action="store_true",
        help="serve over HTTPS, generating a self-signed certificate if needed",
    )
    parser.add_argument("--cert", help="TLS certificate file (implies --tls)")
    parser.add_argument("--key", help="TLS private key file (implies --tls)")
    parser.add_argument("--analysis", choices=("off", "size", "pixel"), help="frame analysis mode")
    parser.add_argument("--max-fps", type=int, help="server-side frame rate cap")
    parser.add_argument("--static", help="directory holding the built web UI")
    parser.add_argument("--log-level", help="uvicorn log level (default info)")
    parser.add_argument("--version", action="version", version=f"BrowseCAM {__version__}")
    return parser


def apply_overrides(settings: Settings, args: argparse.Namespace) -> Settings:
    """Merge CLI flags on top of environment-derived settings."""
    changes: dict[str, object] = {}
    if args.host:
        changes["host"] = args.host
    if args.port:
        changes["port"] = args.port
    if args.passphrase:
        changes["passphrase"] = args.passphrase
    if args.no_auth:
        changes["passphrase"] = ""
    if args.analysis:
        changes["analysis_mode"] = args.analysis
    if args.max_fps:
        changes["max_fps"] = args.max_fps
    if args.static:
        changes["static_dir"] = Path(args.static).expanduser()
    if args.log_level:
        changes["log_level"] = args.log_level.lower()
    if args.cert:
        changes["tls_certfile"] = Path(args.cert).expanduser()
    if args.key:
        changes["tls_keyfile"] = Path(args.key).expanduser()
    return replace(settings, **changes)  # type: ignore[arg-type]


def resolve_tls(settings: Settings, want_tls: bool) -> Settings:
    """Generate a self-signed certificate when ``--tls`` was requested."""
    if settings.tls_enabled or not want_tls:
        return settings
    from .tls import TLSUnavailable, ensure_self_signed

    try:
        cert, key = ensure_self_signed()
    except TLSUnavailable as exc:
        print(f"[browsecam] {exc}", file=sys.stderr)
        raise SystemExit(2) from exc
    return replace(settings, tls_certfile=cert, tls_keyfile=key)


def banner(settings: Settings) -> str:
    lines = [
        "",
        f"  BrowseCAM {__version__}",
        "  " + "-" * 46,
    ]
    for url in access_urls(settings.port, tls=settings.tls_enabled):
        lines.append(f"  {url}")
    lines.append("  " + "-" * 46)
    lines.append(f"  LAN filter : {networks_summary(settings.allowed_networks)}")
    lines.append(f"  Auth       : {'passphrase' if settings.auth_required else 'DISABLED (LAN only)'}")
    lines.append(f"  TLS        : {'on' if settings.tls_enabled else 'off (camera access needs HTTPS)'}")
    lines.append(f"  Analysis   : {settings.analysis_mode}")
    limits = f"{settings.max_cameras} cameras / {settings.max_viewers} viewers / {settings.max_fps} fps"
    lines.append(f"  Limits     : {limits}")
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    level_name = (args.log_level or os.environ.get(ENV_PREFIX + "LOG_LEVEL", "info")).upper()
    logging.basicConfig(
        level=getattr(logging, level_name, logging.INFO),
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )

    settings = apply_overrides(load_settings(), args)
    settings = resolve_tls(settings, want_tls=args.tls or bool(args.cert or args.key))

    if settings.auth_required and not os.environ.get(ENV_PREFIX + "SECRET_KEY"):
        # Sessions are signed with an ephemeral key; restarting logs everyone out.
        logging.getLogger(__name__).info(
            "using an ephemeral session key (set %sSECRET_KEY to persist logins)", ENV_PREFIX
        )
    if not settings.auth_required and not args.no_auth:
        generated = secrets.token_urlsafe(6)
        print(
            f"[browsecam] no passphrase set. Start with --passphrase {generated} "
            "to require a login, or --no-auth to silence this notice.",
            file=sys.stderr,
        )

    app = create_app(settings)
    print(banner(settings))

    import uvicorn

    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
        log_level=settings.log_level,
        ssl_certfile=str(settings.tls_certfile) if settings.tls_enabled else None,
        ssl_keyfile=str(settings.tls_keyfile) if settings.tls_enabled else None,
        ws_max_size=settings.max_frame_bytes + 4096,
        timeout_graceful_shutdown=5,
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
