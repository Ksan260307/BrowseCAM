from __future__ import annotations

import asyncio

import pytest

from browsecam.analysis import AnalysisPipeline, SizeMotionDetector
from browsecam.hub import Hub, HubFull, Peer, new_peer_id
from browsecam.protocol import decode_frame

from .conftest import make_settings

pytestmark = pytest.mark.asyncio

JPEG = b"\xff\xd8\xff\xe0frame\xff\xd9"


def make_peer(role: str = "camera", ip: str = "192.168.1.2", **kwargs) -> Peer:
    return Peer(id=new_peer_id(), role=role, ip=ip, **kwargs)  # type: ignore[arg-type]


def drain(peer: Peer) -> list:
    return peer.pending()


def json_messages(peer: Peer) -> list[dict]:
    return [payload for kind, payload in drain(peer) if kind == "json"]


# --------------------------------------------------------------------------- #
# Membership
# --------------------------------------------------------------------------- #
async def test_add_and_remove():
    hub = Hub(make_settings())
    peer = hub.add(make_peer())
    assert hub.get(peer.id) is peer
    assert hub.cameras() == [peer]
    assert hub.remove(peer.id) is peer
    assert hub.get(peer.id) is None
    assert hub.remove("nope") is None


async def test_removed_peer_is_marked_closed():
    hub = Hub(make_settings())
    peer = hub.add(make_peer())
    hub.remove(peer.id)
    assert peer.closed.is_set()


async def test_camera_limit():
    hub = Hub(make_settings(max_cameras=2))
    hub.add(make_peer())
    hub.add(make_peer())
    with pytest.raises(HubFull) as excinfo:
        hub.add(make_peer())
    assert excinfo.value.code == "camera_limit"


async def test_viewer_limit():
    hub = Hub(make_settings(max_viewers=1))
    hub.add(make_peer("viewer"))
    with pytest.raises(HubFull) as excinfo:
        hub.add(make_peer("viewer"))
    assert excinfo.value.code == "viewer_limit"


async def test_per_ip_connection_limit():
    hub = Hub(make_settings(max_connections_per_ip=2))
    hub.add(make_peer("viewer", ip="192.168.1.9"))
    hub.add(make_peer("camera", ip="192.168.1.9"))
    with pytest.raises(HubFull) as excinfo:
        hub.add(make_peer("viewer", ip="192.168.1.9"))
    assert excinfo.value.code == "too_many_connections"
    # A different device is unaffected.
    hub.add(make_peer("viewer", ip="192.168.1.10"))


async def test_peer_ids_are_unique_and_ascii():
    ids = {new_peer_id() for _ in range(200)}
    assert len(ids) == 200
    assert all(i.isascii() and len(i) <= 64 for i in ids)


# --------------------------------------------------------------------------- #
# Roster
# --------------------------------------------------------------------------- #
async def test_roster_lists_cameras_only():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera", name="Door"))
    hub.add(make_peer("viewer"))
    payload = hub.roster_payload()
    assert [c["id"] for c in payload["cameras"]] == [camera.id]
    assert payload["viewerCount"] == 1
    assert payload["peerCount"] == 2


async def test_roster_generates_a_fallback_name():
    peer = make_peer("camera")
    assert peer.display_name().startswith("Camera ")
    peer.name = "Garage"
    assert peer.to_roster()["name"] == "Garage"


async def test_broadcast_roster_reaches_everyone():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer"))
    hub.broadcast_roster()
    assert json_messages(camera)[0]["type"] == "roster"
    assert json_messages(viewer)[0]["type"] == "roster"


async def test_broadcast_json_can_target_a_role():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer"))
    assert hub.broadcast_json({"type": "x"}, roles=["viewer"]) == 1
    assert json_messages(camera) == []
    assert json_messages(viewer) == [{"type": "x"}]


# --------------------------------------------------------------------------- #
# Frame relay
# --------------------------------------------------------------------------- #
async def test_publish_frame_reaches_viewers():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer"))
    assert hub.publish_frame(camera.id, JPEG) == 1
    kind, wire = drain(viewer)[0]
    assert kind == "binary"
    decoded = decode_frame(wire)
    assert decoded.peer_id == camera.id
    assert decoded.payload == JPEG


async def test_camera_does_not_receive_its_own_frames():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    assert hub.publish_frame(camera.id, JPEG) == 0
    assert drain(camera) == []


async def test_publish_from_unknown_peer_is_ignored():
    hub = Hub(make_settings())
    assert hub.publish_frame("ghost", JPEG) == 0


async def test_viewer_cannot_publish():
    hub = Hub(make_settings())
    viewer = hub.add(make_peer("viewer"))
    assert hub.publish_frame(viewer.id, JPEG) == 0


async def test_subscriptions_filter_delivery():
    hub = Hub(make_settings())
    cam_a = hub.add(make_peer("camera"))
    cam_b = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer"))
    viewer.subscribe_all = False
    viewer.subscriptions = {cam_a.id}

    assert hub.publish_frame(cam_a.id, JPEG) == 1
    assert hub.publish_frame(cam_b.id, JPEG) == 0


async def test_queue_drops_stale_frames_instead_of_blocking():
    hub = Hub(make_settings(outbound_queue_size=1))
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer", queue_size=1))
    for _ in range(5):
        hub.publish_frame(camera.id, JPEG)
    assert viewer.pending_frames == 1
    assert viewer.frames_dropped == 4


async def test_control_messages_survive_a_frame_burst():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer", queue_size=1))
    hub.broadcast_roster()
    for _ in range(20):
        hub.publish_frame(camera.id, JPEG)
    kinds = [kind for kind, _ in drain(viewer)]
    assert kinds.count("json") == 1  # the roster was not evicted by video
    assert kinds.count("binary") == 1


async def test_next_outbound_prefers_control_then_video():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer"))
    hub.publish_frame(camera.id, JPEG)
    viewer.send_json({"type": "late"})
    assert (await viewer.next_outbound())[0] == "json"
    assert (await viewer.next_outbound())[0] == "binary"


async def test_next_outbound_waits_for_new_work():
    peer = make_peer("viewer")
    task = asyncio.create_task(peer.next_outbound())
    await asyncio.sleep(0)
    assert not task.done()
    peer.send_json({"type": "hello"})
    assert await asyncio.wait_for(task, timeout=1) == ("json", {"type": "hello"})


async def test_frame_counters():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    hub.add(make_peer("viewer"))
    hub.publish_frame(camera.id, JPEG)
    hub.publish_frame(camera.id, JPEG)
    assert camera.frames_sent == 2
    assert hub.stats()["framesSent"] == 2


async def test_stats_survive_a_disconnect():
    """Per-peer tallies vanish on disconnect; the hub totals must not."""
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer", queue_size=1))
    for _ in range(4):
        hub.publish_frame(camera.id, JPEG)
    hub.remove(camera.id)
    hub.remove(viewer.id)

    stats = hub.stats()
    assert stats["peers"] == 0
    assert stats["framesSent"] == 4
    assert stats["framesDropped"] == 3


# --------------------------------------------------------------------------- #
# Commands and audience
# --------------------------------------------------------------------------- #
async def test_route_command_to_camera():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer"))
    assert hub.route_command(viewer, camera.id, "torch", True) is True
    message = json_messages(camera)[0]
    assert message == {"type": "command", "from": viewer.id, "action": "torch", "value": True}


async def test_route_command_to_missing_camera():
    hub = Hub(make_settings())
    viewer = hub.add(make_peer("viewer"))
    assert hub.route_command(viewer, "ghost", "torch", True) is False


async def test_route_command_refuses_viewer_target():
    hub = Hub(make_settings())
    viewer = hub.add(make_peer("viewer"))
    other = hub.add(make_peer("viewer"))
    assert hub.route_command(viewer, other.id, "torch", True) is False


async def test_route_command_disabled_by_settings():
    hub = Hub(make_settings(allow_remote_control=False))
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer"))
    assert hub.route_command(viewer, camera.id, "torch", True) is False


async def test_audience_notification_counts_subscribers():
    hub = Hub(make_settings())
    camera = hub.add(make_peer("camera"))
    watching = hub.add(make_peer("viewer"))
    ignoring = hub.add(make_peer("viewer"))
    ignoring.subscribe_all = False
    ignoring.subscriptions = {"someone-else"}

    hub.notify_camera_audience()
    message = json_messages(camera)[0]
    assert message == {"type": "audience", "viewers": 1, "total": 2}
    assert watching.wants(camera.id) is True


# --------------------------------------------------------------------------- #
# Analysis integration
# --------------------------------------------------------------------------- #
async def test_analysis_events_are_broadcast():
    pipeline = AnalysisPipeline(SizeMotionDetector(threshold=0.01), interval=0.0, cooldown=0.0)
    hub = Hub(make_settings(), pipeline)
    camera = hub.add(make_peer("camera"))
    viewer = hub.add(make_peer("viewer"))

    hub.publish_frame(camera.id, b"\xff\xd8" + b"a" * 100 + b"\xff\xd9")
    hub.publish_frame(camera.id, b"\xff\xd8" + b"a" * 5000 + b"\xff\xd9")

    analysis = [m for m in json_messages(viewer) if m["type"] == "analysis"]
    assert analysis
    assert analysis[0]["cameraId"] == camera.id
    assert analysis[0]["events"][0]["kind"] == "motion"
    assert hub.recent_events()


async def test_removing_a_camera_clears_analysis_state():
    pipeline = AnalysisPipeline(SizeMotionDetector(), interval=0.0)
    hub = Hub(make_settings(), pipeline)
    camera = hub.add(make_peer("camera"))
    hub.publish_frame(camera.id, JPEG)
    hub.remove(camera.id)
    assert camera.id not in pipeline._last_run


async def test_stats_shape():
    hub = Hub(make_settings())
    hub.add(make_peer("camera"))
    stats = hub.stats()
    assert stats["cameras"] == 1
    assert stats["viewers"] == 0
    assert stats["analysis"]["enabled"] is False
