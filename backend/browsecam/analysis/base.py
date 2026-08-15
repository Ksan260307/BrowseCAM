"""Extension points for frame analysis.

Every JPEG frame passes through the hub, so future detectors (object
detection, face blurring, zone intrusion, ...) only need to implement
:class:`FrameAnalyzer` and register themselves in
:data:`browsecam.analysis.registry.ANALYZERS`.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable


@dataclass(frozen=True)
class AnalysisEvent:
    """Something worth telling the operator about."""

    camera_id: str
    kind: str
    score: float
    at: float = field(default_factory=time.time)
    detail: dict[str, Any] = field(default_factory=dict)

    def to_json(self) -> dict[str, Any]:
        return {
            "cameraId": self.camera_id,
            "kind": self.kind,
            "score": round(self.score, 4),
            "at": self.at,
            "detail": self.detail,
        }


@runtime_checkable
class FrameAnalyzer(Protocol):
    """Analyses one frame at a time, per camera."""

    name: str

    def analyze(self, camera_id: str, payload: bytes, *, at: float) -> list[AnalysisEvent]:
        """Return zero or more events for this frame."""
        ...

    def forget(self, camera_id: str) -> None:
        """Drop any per-camera state (called when a camera disconnects)."""
        ...


class BaseAnalyzer:
    """Convenience base with per-camera state bookkeeping."""

    name = "base"

    def __init__(self) -> None:
        self._state: dict[str, Any] = {}

    def analyze(self, camera_id: str, payload: bytes, *, at: float) -> list[AnalysisEvent]:  # pragma: no cover
        raise NotImplementedError

    def forget(self, camera_id: str) -> None:
        self._state.pop(camera_id, None)

    def reset(self) -> None:
        self._state.clear()
