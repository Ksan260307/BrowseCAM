from __future__ import annotations

import io

import pytest

from browsecam.analysis import (
    ANALYZERS,
    PILLOW_AVAILABLE,
    AnalysisEvent,
    AnalysisPipeline,
    BaseAnalyzer,
    FrameAnalyzer,
    PixelMotionDetector,
    SizeMotionDetector,
    build_analyzer,
    events_to_json,
)

requires_pillow = pytest.mark.skipif(not PILLOW_AVAILABLE, reason="Pillow is not installed")


def frame(size: int) -> bytes:
    return b"\xff\xd8" + b"x" * size + b"\xff\xd9"


def jpeg_of(color: int, *, noise: bool = False) -> bytes:
    from PIL import Image

    image = Image.new("L", (64, 64), color)
    if noise:
        for x in range(0, 64, 2):
            for y in range(0, 64, 2):
                image.putpixel((x, y), (color + 120) % 256)
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=80)
    return buffer.getvalue()


# --------------------------------------------------------------------------- #
# Event model
# --------------------------------------------------------------------------- #
def test_event_json_shape():
    event = AnalysisEvent(camera_id="cam", kind="motion", score=0.123456, at=99.0, detail={"a": 1})
    assert event.to_json() == {
        "cameraId": "cam",
        "kind": "motion",
        "score": 0.1235,
        "at": 99.0,
        "detail": {"a": 1},
    }


def test_events_to_json_list():
    events = [AnalysisEvent("c", "motion", 0.5), AnalysisEvent("c", "motion", 0.6)]
    assert len(events_to_json(events)) == 2


def test_base_analyzer_requires_implementation():
    with pytest.raises(NotImplementedError):
        BaseAnalyzer().analyze("cam", b"", at=0.0)


def test_detectors_satisfy_the_protocol():
    assert isinstance(SizeMotionDetector(), FrameAnalyzer)
    assert set(ANALYZERS) == {"size", "pixel"}


# --------------------------------------------------------------------------- #
# Size-based detector
# --------------------------------------------------------------------------- #
def test_size_detector_needs_a_baseline():
    detector = SizeMotionDetector(threshold=0.1)
    assert detector.analyze("cam", frame(1000), at=0.0) == []


def test_size_detector_flags_a_jump():
    detector = SizeMotionDetector(threshold=0.1)
    detector.analyze("cam", frame(1000), at=0.0)
    events = detector.analyze("cam", frame(4000), at=1.0)
    assert len(events) == 1
    assert events[0].kind == "motion"
    assert events[0].detail["method"] == "size"
    assert 0 < events[0].score <= 1.0


def test_size_detector_ignores_small_changes():
    detector = SizeMotionDetector(threshold=0.5)
    detector.analyze("cam", frame(1000), at=0.0)
    assert detector.analyze("cam", frame(1010), at=1.0) == []


def test_size_detector_tracks_cameras_separately():
    detector = SizeMotionDetector(threshold=0.1)
    detector.analyze("a", frame(1000), at=0.0)
    detector.analyze("b", frame(9000), at=0.0)
    assert detector.analyze("a", frame(1010), at=1.0) == []
    assert detector.analyze("b", frame(1000), at=1.0)


def test_size_detector_forget_and_reset():
    detector = SizeMotionDetector(threshold=0.1)
    detector.analyze("cam", frame(1000), at=0.0)
    detector.forget("cam")
    assert detector.analyze("cam", frame(9000), at=1.0) == []
    detector.analyze("cam", frame(9000), at=2.0)
    detector.reset()
    assert detector.analyze("cam", frame(1000), at=3.0) == []


def test_size_detector_smoothing_absorbs_drift():
    detector = SizeMotionDetector(threshold=0.25, smoothing=1.0)
    detector.analyze("cam", frame(1000), at=0.0)
    # Each step is under the threshold, so a slow drift never fires.
    for step in range(1, 6):
        assert detector.analyze("cam", frame(1000 + step * 100), at=float(step)) == []


# --------------------------------------------------------------------------- #
# Pixel detector
# --------------------------------------------------------------------------- #
@requires_pillow
def test_pixel_detector_ignores_a_static_scene():
    detector = PixelMotionDetector(threshold=0.05)
    still = jpeg_of(120)
    detector.analyze("cam", still, at=0.0)
    assert detector.analyze("cam", still, at=1.0) == []


@requires_pillow
def test_pixel_detector_flags_a_changed_scene():
    detector = PixelMotionDetector(threshold=0.05)
    detector.analyze("cam", jpeg_of(20), at=0.0)
    events = detector.analyze("cam", jpeg_of(230), at=1.0)
    assert len(events) == 1
    assert events[0].detail["method"] == "pixel"
    assert events[0].detail["totalCells"] == 32 * 32
    assert events[0].detail["changedCells"] > 0


@requires_pillow
def test_pixel_detector_survives_corrupt_frames():
    detector = PixelMotionDetector()
    assert detector.analyze("cam", b"\xff\xd8not-a-jpeg\xff\xd9", at=0.0) == []


@requires_pillow
def test_pixel_detector_first_frame_is_silent():
    assert PixelMotionDetector().analyze("cam", jpeg_of(50), at=0.0) == []


# --------------------------------------------------------------------------- #
# Factory
# --------------------------------------------------------------------------- #
def test_build_analyzer_off():
    assert build_analyzer("off", threshold=0.1) is None


def test_build_analyzer_size():
    assert isinstance(build_analyzer("size", threshold=0.1), SizeMotionDetector)


def test_build_analyzer_unknown():
    with pytest.raises(ValueError):
        build_analyzer("teleport", threshold=0.1)


def test_build_analyzer_pixel_falls_back_without_pillow(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("browsecam.analysis.pipeline.PILLOW_AVAILABLE", False)
    assert isinstance(build_analyzer("pixel", threshold=0.1), SizeMotionDetector)


# --------------------------------------------------------------------------- #
# Pipeline
# --------------------------------------------------------------------------- #
def test_disabled_pipeline_does_nothing():
    pipeline = AnalysisPipeline(None)
    assert pipeline.enabled is False
    assert pipeline.submit("cam", frame(100)) == []
    assert pipeline.describe()["analyzer"] is None


def test_pipeline_throttles_by_interval():
    pipeline = AnalysisPipeline(SizeMotionDetector(threshold=0.1), interval=1.0, cooldown=0.0)
    pipeline.submit("cam", frame(1000), now=0.0)
    assert pipeline.submit("cam", frame(9000), now=0.5) == []  # skipped: too soon
    assert pipeline.submit("cam", frame(9000), now=1.5)


def test_pipeline_cooldown_suppresses_repeats():
    pipeline = AnalysisPipeline(SizeMotionDetector(threshold=0.1), interval=0.0, cooldown=10.0)
    pipeline.submit("cam", frame(1000), now=0.0)
    assert pipeline.submit("cam", frame(9000), now=1.0)
    assert pipeline.submit("cam", frame(200), now=2.0) == []


def test_pipeline_forget_clears_state():
    pipeline = AnalysisPipeline(SizeMotionDetector(threshold=0.1), interval=1.0)
    pipeline.submit("cam", frame(1000), now=0.0)
    pipeline.forget("cam")
    assert pipeline.submit("cam", frame(1000), now=0.1) == []  # baseline rebuilt, no event


def test_pipeline_survives_a_broken_analyzer():
    class Exploding(BaseAnalyzer):
        name = "boom"

        def analyze(self, camera_id, payload, *, at):
            raise RuntimeError("detector crashed")

    pipeline = AnalysisPipeline(Exploding(), interval=0.0)
    assert pipeline.submit("cam", frame(100)) == []


def test_pipeline_describe():
    pipeline = AnalysisPipeline(SizeMotionDetector(), interval=0.25, cooldown=2.0)
    assert pipeline.describe() == {
        "enabled": True,
        "analyzer": "size",
        "interval": 0.25,
        "cooldown": 2.0,
    }
