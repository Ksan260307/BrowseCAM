"""Pure-ASGI middleware so HTTP *and* WebSocket scopes are covered.

``BaseHTTPMiddleware`` only sees ``http`` scopes, which would leave the
WebSocket -- the part that actually carries video -- outside the network gate.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

from .config import Settings
from .security import client_ip, ip_allowed, origin_allowed, security_headers

logger = logging.getLogger(__name__)

Scope = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[MutableMapping[str, Any]]]
Send = Callable[[MutableMapping[str, Any]], Awaitable[None]]

WS_POLICY_VIOLATION = 1008


def header_value(scope: Scope, name: str) -> str | None:
    """Case-insensitive header lookup on a raw ASGI scope."""
    wanted = name.lower().encode()
    for key, value in scope.get("headers", []):
        if key.lower() == wanted:
            return value.decode("latin-1")
    return None


async def _deny_http(send: Send, status: int, code: str, message: str) -> None:
    body = json.dumps({"error": code, "message": message}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"cache-control", b"no-store"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


async def _deny_ws(send: Send) -> None:
    await send({"type": "websocket.close", "code": WS_POLICY_VIOLATION})


class LanGuardMiddleware:
    """Rejects any request whose client address is outside the allowed networks."""

    def __init__(self, app: Any, settings: Settings) -> None:
        self.app = app
        self.settings = settings

    def allows(self, scope: Scope) -> bool:
        if not self.settings.enforce_lan_only:
            return True
        peer = scope.get("client")
        host = peer[0] if peer else None
        ip = client_ip(
            host,
            header_value(scope, "x-forwarded-for"),
            trust_forwarded_for=self.settings.trust_forwarded_for,
        )
        return ip_allowed(ip, self.settings.allowed_networks)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        if self.allows(scope):
            await self.app(scope, receive, send)
            return

        peer = scope.get("client")
        logger.warning("blocked non-LAN client %s on %s", peer, scope.get("path"))
        if scope["type"] == "http":
            await _deny_http(
                send,
                403,
                "outside_lan",
                "BrowseCAM only accepts connections from the local network.",
            )
        else:
            await _deny_ws(send)


class OriginGuardMiddleware:
    """Blocks cross-origin requests, including WebSocket upgrades.

    WebSockets are not covered by CORS, so without this check any web page the
    user visits could open a socket to their camera hub.
    """

    def __init__(self, app: Any, settings: Settings) -> None:
        self.app = app
        self.settings = settings

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            origin = header_value(scope, "origin")
            host = header_value(scope, "host")
            unsafe_method = scope.get("method") in {"POST", "PUT", "PATCH", "DELETE"}
            if (scope["type"] == "websocket" or unsafe_method) and not origin_allowed(origin, host):
                logger.warning("blocked cross-origin request origin=%r host=%r", origin, host)
                if scope["type"] == "http":
                    await _deny_http(send, 403, "bad_origin", "cross-origin request rejected")
                else:
                    await _deny_ws(send)
                return
        await self.app(scope, receive, send)


class SecurityHeadersMiddleware:
    """Adds hardening headers to every HTTP response."""

    def __init__(self, app: Any, settings: Settings) -> None:
        self.app = app
        self.headers = [
            (k.lower().encode("latin-1"), v.encode("latin-1"))
            for k, v in security_headers(tls=settings.tls_enabled).items()
        ]

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_wrapper(message: MutableMapping[str, Any]) -> None:
            if message["type"] == "http.response.start":
                existing = {k.lower() for k, _ in message.get("headers", [])}
                message.setdefault("headers", [])
                for key, value in self.headers:
                    if key not in existing:
                        message["headers"].append((key, value))
            await send(message)

        await self.app(scope, receive, send_wrapper)
