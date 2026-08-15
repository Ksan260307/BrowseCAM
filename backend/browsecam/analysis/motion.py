"""Motion detectors.

Two implementations with different dependency footprints:

``SizeMotionDetector``
    Zero dependencies. A JPEG of a static scene compresses to a very stable
    byte size; movement changes the high-frequency content and therefore the
    size. Crude, but useful as a always-available default.

``PixelMotionDetector``
    Requires Pillow (``pip install browsecam[analysis]``). Decodes each frame
    to a small grayscale thumbnail and compares it with the previous one --
    the classic frame-differencing approach, and the natural place to grow
    into OpenCV/ML detectors later.
"""

from __future__ import annotations

import io
from typing import Any

from .base import AnalysisEvent, BaseAnalyzer

try:  # pragma: no cover - availability depends on the install extra
    from PIL import Image

    PILLOW_AVAILABLE = True
except Exception:
    Image = None  # type: ignore[assignment]
    PILLOW_AVAILABLE = False


class SizeMotionDetector(BaseAnalyzer):
    """Dependency-free motion heuristic based on compressed frame size."""

    name = "size"

    def __init__(self, threshold: float = 0.06, smoothing: float = 0.2) -> None:
        super().__init__()
        self.threshold = threshold
        self.smoothing = smoothing

    def analyze(self, camera_id: str, payload: bytes, *, at: float) -> list[AnalysisEvent]:
        size = float(len(payload))
        baseline = self._state.get(camera_id)
        if baseline is None or baseline <= 0:
            self._state[camera_id] = size
            return []
        score = abs(size - baseline) / baseline
        # Exponential moving average keeps slow lighting drift from triggering.
        self._state[camera_id] = baseline * (1 - self.smoothing) + size * self.smoothing
        if score >= self.threshold:
            return [
                AnalysisEvent(
                    camera_id=camera_id,
                    kind="motion",
                    score=min(score, 1.0),
                    at=at,
                    detail={"method": self.name, "bytes": int(size)},
                )
            ]
        return []


class PixelMotionDetector(BaseAnalyzer):
    """Frame-differencing motion detection on a downscaled grayscale image."""

    name = "pixel"
    grid = 32

    def __init__(self, threshold: float = 0.06) -> None:
        super().__init__()
        if not PILLOW_AVAILABLE:  # pragma: no cover - guarded by factory
            raise RuntimeError("PixelMotionDetector requires Pillow; install browsecam[analysis]")
        self.threshold = threshold

    def _thumbnail(self, payload: bytes) -> list[int] | None:
        try:
            with Image.open(io.BytesIO(payload)) as img:  # type: ignore[union-attr]
                small = img.convert("L").resize((self.grid, self.grid))
                # tobytes() on mode "L" is one byte per pixel, row major.
                return list(small.tobytes())
        except Exception:
            return None

    def analyze(self, camera_id: str, payload: bytes, *, at: float) -> list[AnalysisEvent]:
        current = self._thumbnail(payload)
        if current is None:
            return []
        previous: Any = self._state.get(camera_id)
        self._state[camera_id] = current
        if previous is None or len(previous) != len(current):
            return []
        total = sum(abs(a - b) for a, b in zip(previous, current, strict=True))
        score = total / (len(current) * 255.0)
        if score >= self.threshold:
            changed = sum(1 for a, b in zip(previous, current, strict=True) if abs(a - b) > 24)
            return [
                AnalysisEvent(
                    camera_id=camera_id,
                    kind="motion",
                    score=min(score, 1.0),
                    at=at,
                    detail={
                        "method": self.name,
                        "changedCells": changed,
                        "totalCells": len(current),
                    },
                )
            ]
        return []
