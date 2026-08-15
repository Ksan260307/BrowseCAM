"""The relay hub: tracks peers, fans frames out, keeps the roster in sync."""

from __future__ import annotations

import asyncio
import logging
import secrets
import time
from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any, Literal

from .analysis import AnalysisPipeline, events_to_json
from .config import Settings
from .protocol import Role, encode_frame

logger = logging.getLogger(__name__)

OutboundKind = Literal["json", "binary"]
Outbound = tuple[OutboundKind, Any]

#: How many control messages may pile up before the oldest is discarded.
CONTROL_BACKLOG = 64

#: Detection events kept for late-joining viewers and /api/events.
EVENT_HISTORY = 50


class HubFull(Exception):
    """Raised when a new peer would exceed the configured capacity."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def new_peer_id() -> str:
    """Short, unguessable, ASCII-safe id (fits the binary frame header)."""
    return secrets.token_hex(8)


@dataclass
class Peer:
    """One connected browser tab."""

    id: str
    role: Role
    ip: str
    name: str = ""
    queue_size: int = 2
    joined_at: float = field(default_factory=time.time)
    last_seen: float = field(default_factory=time.time)

    # Camera-reported state, mirrored into the roster.
    width: int = 0
    height: int = 0
    fps: int = 0
    quality: int = 0
    facing: str = "unknown"
    video_enabled: bool = True
    torch: bool = False

    # Viewer state.
    subscriptions: set[str] = field(default_factory=set)
    subscribe_all: bool = True

    frames_sent: int = 0
    frames_dropped: int = 0

    def __post_init__(self) -> None:
        # Control and video are queued separately on purpose. Video is
        # latency-sensitive and may be dropped freely; control messages
        # (roster, commands, errors) must never be evicted by a frame burst.
        self._control: deque[dict[str, Any]] = deque(maxlen=CONTROL_BACKLOG)
        self._frames: deque[bytes] = deque(maxlen=max(1, self.queue_size))
        self._wakeup = asyncio.Event()
        self.closed = asyncio.Event()

    # -- outbound ---------------------------------------------------------- #
    def send_json(self, payload: dict[str, Any]) -> None:
        """Queue a control message. Control always wins over video."""
        if len(self._control) == self._control.maxlen:  # pragma: no cover - pathological
            logger.warning("control backlog full for peer %s; dropping oldest", self.id)
        self._control.append(payload)
        self._wakeup.set()

    def send_frame(self, data: bytes) -> bool:
        """Queue a video frame, discarding the stalest one when backed up.

        Showing the newest frame beats showing every frame, so backpressure is
        resolved by discarding -- never by blocking the publishing camera.
        """
        if len(self._frames) == self._frames.maxlen:
            self.frames_dropped += 1
        self._frames.append(data)
        self._wakeup.set()
        return True

    def _pop(self) -> Outbound | None:
        if self._control:
            return ("json", self._control.popleft())
        if self._frames:
            return ("binary", self._frames.popleft())
        return None

    async def next_outbound(self) -> Outbound:
        """Await the next thing to write to this peer's socket."""
        while True:
            # Clear before checking so a producer that appends between the
            # check and the wait still wakes us up.
            self._wakeup.clear()
            item = self._pop()
            if item is not None:
                return item
            await self._wakeup.wait()

    def pending(self) -> list[Outbound]:
        """Drain everything queued (used by tests and diagnostics)."""
        items: list[Outbound] = [("json", m) for m in self._control]
        items.extend(("binary", f) for f in self._frames)
        self._control.clear()
        self._frames.clear()
        self._wakeup.clear()
        return items

    @property
    def pending_frames(self) -> int:
        return len(self._frames)

    def wants(self, camera_id: str) -> bool:
        return self.subscribe_all or camera_id in self.subscriptions

    # -- roster ------------------------------------------------------------ #
    def display_name(self) -> str:
        return self.name or f"Camera {self.id[:4].upper()}"

    def to_roster(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.display_name(),
            "width": self.width,
            "height": self.height,
            "fps": self.fps,
            "quality": self.quality,
            "facing": self.facing,
            "videoEnabled": self.video_enabled,
            "torch": self.torch,
            "joinedAt": self.joined_at,
            "framesSent": self.frames_sent,
        }


class Hub:
    """Single-room relay. One LAN, one hub -- no cross-room routing needed."""

    def __init__(self, settings: Settings, pipeline: AnalysisPipeline | None = None) -> None:
        self.settings = settings
        self.pipeline = pipeline or AnalysisPipeline(None)
        self._peers: dict[str, Peer] = {}
        self._events: list[dict[str, Any]] = []
        # Cumulative counters: per-peer tallies vanish when a peer disconnects,
        # so the hub keeps its own running totals for /api/stats.
        self._frames_published = 0
        self._frames_dropped_retired = 0

    # -- membership -------------------------------------------------------- #
    def peers(self) -> list[Peer]:
        return list(self._peers.values())

    def get(self, peer_id: str) -> Peer | None:
        return self._peers.get(peer_id)

    def cameras(self) -> list[Peer]:
        return [p for p in self._peers.values() if p.role == "camera"]

    def viewers(self) -> list[Peer]:
        return [p for p in self._peers.values() if p.role == "viewer"]

    def connections_from(self, ip: str) -> int:
        return sum(1 for p in self._peers.values() if p.ip == ip)

    def add(self, peer: Peer) -> Peer:
        """Register a peer, enforcing the capacity limits."""
        if self.connections_from(peer.ip) >= self.settings.max_connections_per_ip:
            raise HubFull("too_many_connections", "too many connections from this device")
        if peer.role == "camera" and len(self.cameras()) >= self.settings.max_cameras:
            raise HubFull("camera_limit", "camera limit reached")
        if peer.role == "viewer" and len(self.viewers()) >= self.settings.max_viewers:
            raise HubFull("viewer_limit", "viewer limit reached")
        self._peers[peer.id] = peer
        logger.info("peer joined id=%s role=%s ip=%s", peer.id, peer.role, peer.ip)
        return peer

    def remove(self, peer_id: str) -> Peer | None:
        peer = self._peers.pop(peer_id, None)
        if peer is not None:
            self._frames_dropped_retired += peer.frames_dropped
            peer.closed.set()
            self.pipeline.forget(peer_id)
            logger.info("peer left id=%s role=%s", peer.id, peer.role)
        return peer

    # -- roster ------------------------------------------------------------ #
    def roster_payload(self) -> dict[str, Any]:
        cameras = sorted(self.cameras(), key=lambda p: p.joined_at)
        return {
            "type": "roster",
            "cameras": [p.to_roster() for p in cameras],
            "viewerCount": len(self.viewers()),
            "peerCount": len(self._peers),
        }

    def broadcast_roster(self) -> None:
        payload = self.roster_payload()
        for peer in self._peers.values():
            peer.send_json(payload)

    def broadcast_json(self, payload: dict[str, Any], *, roles: Iterable[Role] | None = None) -> int:
        targets = [p for p in self._peers.values() if roles is None or p.role in roles]
        for peer in targets:
            peer.send_json(payload)
        return len(targets)

    # -- media ------------------------------------------------------------- #
    def publish_frame(self, camera_id: str, payload: bytes) -> int:
        """Fan a JPEG out to every subscribed viewer. Returns the delivery count."""
        camera = self._peers.get(camera_id)
        if camera is None or camera.role != "camera":
            return 0
        camera.last_seen = time.time()
        camera.frames_sent += 1
        self._frames_published += 1

        wire = encode_frame(camera_id, payload)
        delivered = 0
        for peer in self._peers.values():
            if peer.id == camera_id or peer.role != "viewer":
                continue
            if not peer.wants(camera_id):
                continue
            if peer.send_frame(wire):
                delivered += 1

        events = self.pipeline.submit(camera_id, payload)
        if events:
            serialised = events_to_json(events)
            self._events = [*self._events, *serialised][-EVENT_HISTORY:]
            self.broadcast_json({"type": "analysis", "cameraId": camera_id, "events": serialised})
        return delivered

    def recent_events(self) -> list[dict[str, Any]]:
        return list(self._events)

    # -- control ----------------------------------------------------------- #
    def route_command(self, sender: Peer, target_id: str, action: str, value: Any) -> bool:
        """Forward a viewer command to one camera. Returns False if undeliverable."""
        if not self.settings.allow_remote_control:
            return False
        target = self._peers.get(target_id)
        if target is None or target.role != "camera":
            return False
        target.send_json(
            {
                "type": "command",
                "from": sender.id,
                "action": action,
                "value": value,
            }
        )
        return True

    def notify_camera_audience(self) -> None:
        """Tell each camera how many people are watching it."""
        viewers = self.viewers()
        for camera in self.cameras():
            watching = sum(1 for v in viewers if v.wants(camera.id))
            camera.send_json({"type": "audience", "viewers": watching, "total": len(viewers)})

    def stats(self) -> dict[str, Any]:
        return {
            "cameras": len(self.cameras()),
            "viewers": len(self.viewers()),
            "peers": len(self._peers),
            "framesSent": self._frames_published,
            "framesDropped": self._frames_dropped_retired + sum(p.frames_dropped for p in self._peers.values()),
            "analysis": self.pipeline.describe(),
        }
