"""WebSocket endpoint: the video relay and control channel."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect

from ..config import Settings
from ..hub import Hub, HubFull, Peer, new_peer_id
from ..protocol import (
    CameraStatus,
    CommandMessage,
    PingMessage,
    ProtocolError,
    SubscribeMessage,
    error_message,
    looks_like_jpeg,
    parse_client_message,
    welcome_message,
)
from ..security import FrameThrottle, TokenError, client_ip, verify_token

logger = logging.getLogger(__name__)

router = APIRouter()

#: WebSocket close codes (4000-4999 is the application-defined range).
CLOSE_UNAUTHORIZED = 4401
CLOSE_CAPACITY = 4409
CLOSE_BAD_REQUEST = 4400
CLOSE_IDLE = 4408

#: Drop a connection that has not said anything for this long.
IDLE_TIMEOUT = 90.0


def _authorized(websocket: WebSocket, settings: Settings) -> bool:
    if not settings.auth_required:
        return True
    from .api import SESSION_COOKIE

    try:
        verify_token(settings.secret_key, websocket.cookies.get(SESSION_COOKIE))
    except TokenError:
        return False
    return True


async def _writer(websocket: WebSocket, peer: Peer) -> None:
    """Drain the peer's outbound queue onto the socket."""
    try:
        while True:
            kind, payload = await peer.next_outbound()
            if kind == "json":
                await websocket.send_text(json.dumps(payload, separators=(",", ":")))
            else:
                await websocket.send_bytes(payload)
    except (WebSocketDisconnect, RuntimeError):
        pass
    except asyncio.CancelledError:  # pragma: no cover - normal shutdown path
        raise
    except Exception:
        logger.exception("writer failed for peer %s", peer.id)


def _apply_status(peer: Peer, status: CameraStatus) -> None:
    peer.name = status.name or peer.name
    peer.width = status.width
    peer.height = status.height
    peer.fps = status.fps
    peer.quality = status.quality
    peer.facing = status.facing
    peer.video_enabled = status.video_enabled
    peer.torch = status.torch


@router.websocket("/ws")
async def websocket_endpoint(
    websocket: WebSocket,
    role: str = Query(default="viewer"),
    name: str = Query(default="", max_length=48),
) -> None:
    settings: Settings = websocket.app.state.settings
    hub: Hub = websocket.app.state.hub

    if role not in ("camera", "viewer"):
        await websocket.close(code=CLOSE_BAD_REQUEST, reason="unknown role")
        return
    if not _authorized(websocket, settings):
        await websocket.close(code=CLOSE_UNAUTHORIZED, reason="login required")
        return

    peer_host = websocket.client.host if websocket.client else None
    ip = client_ip(peer_host, trust_forwarded_for=settings.trust_forwarded_for)
    peer = Peer(
        id=new_peer_id(),
        role=role,  # type: ignore[arg-type]
        ip=str(ip) if ip else "unknown",
        name="".join(ch for ch in name if ch.isprintable())[:48],
        queue_size=settings.outbound_queue_size,
    )

    try:
        hub.add(peer)
    except HubFull as exc:
        await websocket.close(code=CLOSE_CAPACITY, reason=exc.code)
        return

    await websocket.accept()
    throttle = FrameThrottle(max_fps=settings.max_fps)
    writer = asyncio.create_task(_writer(websocket, peer), name=f"ws-writer-{peer.id}")

    peer.send_json(welcome_message(peer.id, peer.role, settings.public_config()))
    hub.broadcast_roster()
    hub.notify_camera_audience()

    try:
        while True:
            try:
                message = await asyncio.wait_for(websocket.receive(), timeout=IDLE_TIMEOUT)
            except TimeoutError:
                logger.info("closing idle peer %s", peer.id)
                await websocket.close(code=CLOSE_IDLE, reason="idle")
                break

            if message["type"] == "websocket.disconnect":
                break

            data = message.get("bytes")
            if data is not None:
                _handle_binary(hub, peer, throttle, settings, data)
                continue

            text = message.get("text")
            if text is not None:
                _handle_text(hub, peer, settings, text)
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("websocket loop failed for peer %s", peer.id)
    finally:
        writer.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await writer
        hub.remove(peer.id)
        hub.broadcast_roster()
        hub.notify_camera_audience()
        with contextlib.suppress(Exception):
            await websocket.close()


def _handle_binary(hub: Hub, peer: Peer, throttle: FrameThrottle, settings: Settings, data: bytes) -> None:
    """Ingest a video frame from a camera peer."""
    if peer.role != "camera":
        peer.send_json(error_message("not_a_camera", "only cameras may publish frames"))
        return
    if len(data) > settings.max_frame_bytes:
        peer.send_json(error_message("frame_too_large", f"frame exceeds {settings.max_frame_bytes} bytes"))
        return
    if not looks_like_jpeg(data):
        peer.send_json(error_message("bad_frame", "payload is not a JPEG"))
        return
    if not throttle.accept():
        return
    hub.publish_frame(peer.id, data)


def _handle_text(hub: Hub, peer: Peer, settings: Settings, text: str) -> None:
    """Handle a JSON control message."""
    try:
        raw: Any = json.loads(text)
    except json.JSONDecodeError:
        peer.send_json(error_message("bad_json", "message was not valid JSON"))
        return

    try:
        message = parse_client_message(raw)
    except ProtocolError as exc:
        peer.send_json(error_message("bad_message", str(exc)))
        return

    if isinstance(message, PingMessage):
        peer.send_json({"type": "pong", "t": message.t})
        return

    if isinstance(message, CameraStatus):
        if peer.role != "camera":
            peer.send_json(error_message("not_a_camera", "only cameras report status"))
            return
        _apply_status(peer, message)
        hub.broadcast_roster()
        return

    if isinstance(message, SubscribeMessage):
        if peer.role != "viewer":
            peer.send_json(error_message("not_a_viewer", "only viewers subscribe"))
            return
        peer.subscriptions = set(message.camera_ids)
        peer.subscribe_all = not message.camera_ids
        hub.notify_camera_audience()
        return

    if isinstance(message, CommandMessage):
        if not settings.allow_remote_control:
            peer.send_json(error_message("control_disabled", "remote control is disabled"))
            return
        if not hub.route_command(peer, message.target, message.action, message.value):
            peer.send_json(error_message("no_such_camera", "target camera is not connected"))
        return
