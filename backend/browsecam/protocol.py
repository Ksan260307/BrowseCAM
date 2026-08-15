"""Wire protocol shared with the browser client.

Two channels travel over the same WebSocket:

* **Text frames** carry JSON control messages (roster updates, commands, ...).
* **Binary frames** carry JPEG video with a tiny header so the receiver knows
  which camera a frame came from:

  ``` text
  offset  size  field
  0       1     magic  (0xBC)
  1       1     version (1)
  2       1     peer id length (bytes, ASCII)
  3       n     peer id
  3+n     ...   JPEG payload
  ```

The header is 3 bytes plus the id, which keeps per-frame overhead under 40
bytes -- negligible next to a JPEG, and far cheaper than base64 in JSON.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

MAGIC = 0xBC
VERSION = 1
HEADER_SIZE = 3
MAX_PEER_ID = 64

Role = Literal["camera", "viewer"]


class ProtocolError(ValueError):
    """Raised when a peer sends something the hub cannot parse."""


# --------------------------------------------------------------------------- #
# Binary frame codec
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class VideoFrame:
    peer_id: str
    payload: bytes


def encode_frame(peer_id: str, payload: bytes) -> bytes:
    """Serialise a JPEG payload with its owning peer id."""
    ident = peer_id.encode("ascii")
    if len(ident) > MAX_PEER_ID:
        raise ProtocolError(f"peer id too long: {len(ident)} bytes")
    return bytes((MAGIC, VERSION, len(ident))) + ident + payload


def decode_frame(data: bytes) -> VideoFrame:
    """Parse a binary frame; raises :class:`ProtocolError` on bad input."""
    if len(data) < HEADER_SIZE:
        raise ProtocolError("frame shorter than header")
    if data[0] != MAGIC:
        raise ProtocolError("bad magic byte")
    if data[1] != VERSION:
        raise ProtocolError(f"unsupported protocol version {data[1]}")
    id_len = data[2]
    if len(data) < HEADER_SIZE + id_len:
        raise ProtocolError("frame truncated inside peer id")
    peer_id = data[HEADER_SIZE : HEADER_SIZE + id_len].decode("ascii", errors="replace")
    payload = data[HEADER_SIZE + id_len :]
    if not payload:
        raise ProtocolError("frame carries no payload")
    return VideoFrame(peer_id=peer_id, payload=payload)


def looks_like_jpeg(payload: bytes) -> bool:
    """Cheap magic-number check so we never relay arbitrary blobs."""
    return len(payload) > 3 and payload[0] == 0xFF and payload[1] == 0xD8 and payload[-2:] == b"\xff\xd9"


# --------------------------------------------------------------------------- #
# Control messages (client -> server)
# --------------------------------------------------------------------------- #
class CameraStatus(BaseModel):
    """Camera self-report, echoed to viewers in the roster."""

    model_config = {"extra": "forbid"}

    type: Literal["status"] = "status"
    # Generous field limit, then trimmed to 48 printable chars by the validator.
    name: str = Field(default="", max_length=256)
    width: int = Field(default=0, ge=0, le=8192)
    height: int = Field(default=0, ge=0, le=8192)
    fps: int = Field(default=0, ge=0, le=60)
    quality: int = Field(default=70, ge=10, le=100)
    facing: Literal["user", "environment", "unknown"] = "unknown"
    video_enabled: bool = Field(default=True, alias="videoEnabled")
    torch: bool = False

    @field_validator("name")
    @classmethod
    def _clean_name(cls, value: str) -> str:
        cleaned = "".join(ch for ch in value if ch.isprintable()).strip()
        return cleaned[:48]


class SubscribeMessage(BaseModel):
    model_config = {"extra": "forbid"}

    type: Literal["subscribe"] = "subscribe"
    camera_ids: list[str] = Field(default_factory=list, alias="cameraIds", max_length=32)

    @field_validator("camera_ids")
    @classmethod
    def _clean_ids(cls, value: list[str]) -> list[str]:
        return [v for v in value if v and len(v) <= MAX_PEER_ID]


class CommandMessage(BaseModel):
    """Viewer -> camera remote control (forwarded verbatim by the hub)."""

    model_config = {"extra": "forbid"}

    type: Literal["command"] = "command"
    target: str = Field(max_length=MAX_PEER_ID)
    action: Literal["snapshot", "torch", "pause", "resume", "flip", "quality", "fps", "rename"]
    value: str | int | bool | None = None

    @field_validator("value")
    @classmethod
    def _clean_value(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value[:64]
        return value


class PingMessage(BaseModel):
    model_config = {"extra": "forbid"}

    type: Literal["ping"] = "ping"
    t: float | None = None


def parse_client_message(raw: Any) -> BaseModel:
    """Dispatch a decoded JSON object to its message model."""
    if not isinstance(raw, dict):
        raise ProtocolError("message must be a JSON object")
    kind = raw.get("type")
    models: dict[str, type[BaseModel]] = {
        "status": CameraStatus,
        "subscribe": SubscribeMessage,
        "command": CommandMessage,
        "ping": PingMessage,
    }
    model = models.get(kind if isinstance(kind, str) else "")
    if model is None:
        raise ProtocolError(f"unknown message type {kind!r}")
    try:
        return model.model_validate(raw)
    except Exception as exc:
        raise ProtocolError(f"invalid {kind} message: {exc}") from exc


# --------------------------------------------------------------------------- #
# Server -> client helpers
# --------------------------------------------------------------------------- #
def welcome_message(peer_id: str, role: Role, config: dict[str, Any]) -> dict[str, Any]:
    return {"type": "welcome", "peerId": peer_id, "role": role, "config": config}


def error_message(code: str, message: str) -> dict[str, Any]:
    return {"type": "error", "code": code, "message": message}
