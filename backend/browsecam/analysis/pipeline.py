"""Analysis pipeline: samples frames and fans events out to subscribers."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Iterable

from .base import AnalysisEvent, FrameAnalyzer
from .motion import PILLOW_AVAILABLE, PixelMotionDetector, SizeMotionDetector

logger = logging.getLogger(__name__)

EventSink = Callable[[list[AnalysisEvent]], None]


def build_analyzer(mode: str, *, threshold: float) -> FrameAnalyzer | None:
    """Instantiate the analyzer named by ``mode`` (``off`` yields ``None``)."""
    if mode == "off":
        return None
    if mode == "pixel":
        if not PILLOW_AVAILABLE:
            logger.warning("analysis mode 'pixel' requested but Pillow is missing; falling back to 'size'")
            return SizeMotionDetector(threshold=threshold)
        return PixelMotionDetector(threshold=threshold)
    if mode == "size":
        return SizeMotionDetector(threshold=threshold)
    raise ValueError(f"unknown analysis mode {mode!r}")


class AnalysisPipeline:
    """Rate-limited wrapper around a :class:`FrameAnalyzer`.

    Frames arrive at up to ``max_fps`` per camera, which is far more than any
    detector needs. ``interval`` throttles how often a given camera is
    actually analysed so the relay stays responsive.
    """

    def __init__(
        self,
        analyzer: FrameAnalyzer | None,
        *,
        interval: float = 0.5,
        cooldown: float = 3.0,
    ) -> None:
        self.analyzer = analyzer
        self.interval = interval
        self.cooldown = cooldown
        self._last_run: dict[str, float] = {}
        self._last_event: dict[str, float] = {}

    @property
    def enabled(self) -> bool:
        return self.analyzer is not None

    def submit(self, camera_id: str, payload: bytes, *, now: float | None = None) -> list[AnalysisEvent]:
        """Analyse a frame if this camera is due; returns emitted events."""
        if self.analyzer is None:
            return []
        current = now if now is not None else time.monotonic()
        last = self._last_run.get(camera_id)
        if last is not None and current - last < self.interval:
            return []
        self._last_run[camera_id] = current
        try:
            events = self.analyzer.analyze(camera_id, payload, at=time.time())
        except Exception:
            logger.exception("analyzer %s failed on camera %s", getattr(self.analyzer, "name", "?"), camera_id)
            return []
        if not events:
            return []
        previous = self._last_event.get(camera_id)
        if previous is not None and current - previous < self.cooldown:
            return []
        self._last_event[camera_id] = current
        return list(events)

    def forget(self, camera_id: str) -> None:
        self._last_run.pop(camera_id, None)
        self._last_event.pop(camera_id, None)
        if self.analyzer is not None:
            self.analyzer.forget(camera_id)

    def describe(self) -> dict[str, object]:
        return {
            "enabled": self.enabled,
            "analyzer": getattr(self.analyzer, "name", None),
            "interval": self.interval,
            "cooldown": self.cooldown,
        }


def events_to_json(events: Iterable[AnalysisEvent]) -> list[dict[str, object]]:
    return [event.to_json() for event in events]
