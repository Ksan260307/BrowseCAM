"""Pluggable frame-analysis subsystem (motion now, detection/ML later)."""

from .base import AnalysisEvent, BaseAnalyzer, FrameAnalyzer
from .motion import PILLOW_AVAILABLE, PixelMotionDetector, SizeMotionDetector
from .pipeline import AnalysisPipeline, build_analyzer, events_to_json

#: Name -> analyzer class. Register new detectors here.
ANALYZERS: dict[str, type] = {
    SizeMotionDetector.name: SizeMotionDetector,
    PixelMotionDetector.name: PixelMotionDetector,
}

__all__ = [
    "ANALYZERS",
    "PILLOW_AVAILABLE",
    "AnalysisEvent",
    "AnalysisPipeline",
    "BaseAnalyzer",
    "FrameAnalyzer",
    "PixelMotionDetector",
    "SizeMotionDetector",
    "build_analyzer",
    "events_to_json",
]
