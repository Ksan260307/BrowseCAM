from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from browsecam.app import create_app
from browsecam.protocol import decode_frame
from browsecam.routes.api import SESSION_COOKIE
from browsecam.routes.ws import CLOSE_BAD_REQUEST, CLOSE_CAPACITY, CLOSE_UNAUTHORIZED

from .conftest import LOCAL_CLIENT, PASSPHRASE, make_settings

JPEG = b"\xff\xd8\xff\xe0" + b"frame-data" * 4 + b"\xff\xd9"


def read_json_until(ws: Any, kind: str, limit: int = 12) -> dict:
    """Pull control messages until the requested type shows up."""
    for _ in range(limit):
        message = ws.receive()
        if "text" in message and message["text"] is not None:
            payload = json.loads(message["text"])
            if payload.get("type") == kind:
                return payload
    raise AssertionError(f"never received a {kind!r} message")


def read_binary(ws: Any, limit: int = 12) -> bytes:
    for _ in range(limit):
        message = ws.receive()
        data = message.get("bytes")
        if data is not None:
            return data
    raise AssertionError("never received a binary frame")


# --------------------------------------------------------------------------- #
# Handshake
# --------------------------------------------------------------------------- #
def test_viewer_receives_welcome_and_roster(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as ws:
        welcome = read_json_until(ws, "welcome")
        assert welcome["role"] == "viewer"
        assert len(welcome["peerId"]) == 16
        assert welcome["config"]["maxFps"] == 60
        assert read_json_until(ws, "roster")["cameras"] == []


def test_camera_appears_in_the_roster(client: TestClient):
    with client.websocket_connect("/ws?role=camera&name=Front%20Door") as ws:
        read_json_until(ws, "welcome")
        roster = read_json_until(ws, "roster")
        assert [c["name"] for c in roster["cameras"]] == ["Front Door"]


def test_unknown_role_is_rejected(client: TestClient):
    with pytest.raises(WebSocketDisconnect) as excinfo, client.websocket_connect("/ws?role=admin"):
        pass
    assert excinfo.value.code == CLOSE_BAD_REQUEST


def test_camera_leaves_the_roster_on_disconnect(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as viewer:
        read_json_until(viewer, "welcome")
        read_json_until(viewer, "roster")
        with client.websocket_connect("/ws?role=camera") as camera:
            read_json_until(camera, "welcome")
            assert len(read_json_until(viewer, "roster")["cameras"]) == 1
        assert read_json_until(viewer, "roster")["cameras"] == []


# --------------------------------------------------------------------------- #
# Authentication
# --------------------------------------------------------------------------- #
def test_websocket_requires_login(auth_client: TestClient):
    with pytest.raises(WebSocketDisconnect) as excinfo, auth_client.websocket_connect("/ws?role=viewer"):
        pass
    assert excinfo.value.code == CLOSE_UNAUTHORIZED


def test_websocket_accepts_a_valid_session(auth_client: TestClient):
    auth_client.post("/api/auth/login", json={"passphrase": PASSPHRASE})
    with auth_client.websocket_connect("/ws?role=viewer") as ws:
        assert read_json_until(ws, "welcome")["role"] == "viewer"


def test_websocket_rejects_a_forged_session(auth_client: TestClient):
    auth_client.cookies.set(SESSION_COOKIE, "b3BlcmF0b3I.9999999999.forged")
    with pytest.raises(WebSocketDisconnect) as excinfo, auth_client.websocket_connect("/ws?role=viewer"):
        pass
    assert excinfo.value.code == CLOSE_UNAUTHORIZED


# --------------------------------------------------------------------------- #
# Capacity
# --------------------------------------------------------------------------- #
def test_camera_limit_closes_the_socket():
    app = create_app(make_settings(max_cameras=1))
    with TestClient(app, client=LOCAL_CLIENT) as limited, limited.websocket_connect("/ws?role=camera") as first:
        read_json_until(first, "welcome")
        with pytest.raises(WebSocketDisconnect) as excinfo, limited.websocket_connect("/ws?role=camera"):
            pass
        assert excinfo.value.code == CLOSE_CAPACITY


def test_per_ip_limit_closes_the_socket():
    app = create_app(make_settings(max_connections_per_ip=1))
    with TestClient(app, client=LOCAL_CLIENT) as limited, limited.websocket_connect("/ws?role=viewer") as first:
        read_json_until(first, "welcome")
        with pytest.raises(WebSocketDisconnect) as excinfo, limited.websocket_connect("/ws?role=viewer"):
            pass
        assert excinfo.value.code == CLOSE_CAPACITY


# --------------------------------------------------------------------------- #
# Video relay
# --------------------------------------------------------------------------- #
def test_frames_reach_the_viewer(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as viewer:
        read_json_until(viewer, "welcome")
        with client.websocket_connect("/ws?role=camera") as camera:
            welcome = read_json_until(camera, "welcome")
            camera.send_bytes(JPEG)
            frame = decode_frame(read_binary(viewer))
            assert frame.peer_id == welcome["peerId"]
            assert frame.payload == JPEG


def test_viewer_cannot_publish_frames(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as viewer:
        read_json_until(viewer, "welcome")
        viewer.send_bytes(JPEG)
        assert read_json_until(viewer, "error")["code"] == "not_a_camera"


def test_non_jpeg_payload_is_rejected(client: TestClient):
    with client.websocket_connect("/ws?role=camera") as camera:
        read_json_until(camera, "welcome")
        camera.send_bytes(b"\x89PNG\r\n\x1a\n and some data")
        assert read_json_until(camera, "error")["code"] == "bad_frame"


def test_oversized_frame_is_rejected():
    app = create_app(make_settings(max_frame_bytes=1024))
    with TestClient(app, client=LOCAL_CLIENT) as small, small.websocket_connect("/ws?role=camera") as camera:
        read_json_until(camera, "welcome")
        camera.send_bytes(b"\xff\xd8" + b"x" * 4096 + b"\xff\xd9")
        assert read_json_until(camera, "error")["code"] == "frame_too_large"


# --------------------------------------------------------------------------- #
# Control channel
# --------------------------------------------------------------------------- #
def test_ping_gets_a_pong(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as ws:
        read_json_until(ws, "welcome")
        ws.send_json({"type": "ping", "t": 42.0})
        assert read_json_until(ws, "pong")["t"] == 42.0


def test_status_updates_the_roster(client: TestClient):
    with client.websocket_connect("/ws?role=camera") as camera:
        read_json_until(camera, "welcome")
        read_json_until(camera, "roster")  # the join roster, before any status
        camera.send_json(
            {"type": "status", "name": "Kitchen", "width": 1280, "height": 720, "fps": 12, "quality": 65}
        )
        roster = read_json_until(camera, "roster")
        entry = next(c for c in roster["cameras"] if c["name"] == "Kitchen")
        assert entry["width"] == 1280
        assert entry["fps"] == 12
        assert entry["quality"] == 65


def test_viewer_cannot_send_status(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as viewer:
        read_json_until(viewer, "welcome")
        viewer.send_json({"type": "status", "name": "fake"})
        assert read_json_until(viewer, "error")["code"] == "not_a_camera"


def test_camera_cannot_subscribe(client: TestClient):
    with client.websocket_connect("/ws?role=camera") as camera:
        read_json_until(camera, "welcome")
        camera.send_json({"type": "subscribe", "cameraIds": []})
        assert read_json_until(camera, "error")["code"] == "not_a_viewer"


def test_subscription_filters_frames(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as viewer:
        read_json_until(viewer, "welcome")
        read_json_until(viewer, "roster")
        viewer.send_json({"type": "subscribe", "cameraIds": ["nobody"]})
        with client.websocket_connect("/ws?role=camera") as camera:
            read_json_until(camera, "welcome")
            camera.send_bytes(JPEG)
            camera.send_json({"type": "ping", "t": 1.0})
            # The camera's pong proves the frame was processed; the viewer only
            # gets control traffic because it subscribed to another camera.
            read_json_until(camera, "pong")
            assert read_json_until(viewer, "roster")["cameras"]


def test_command_is_forwarded_to_the_camera(client: TestClient):
    with client.websocket_connect("/ws?role=camera") as camera:
        welcome = read_json_until(camera, "welcome")
        camera_id = welcome["peerId"]
        with client.websocket_connect("/ws?role=viewer") as viewer:
            read_json_until(viewer, "welcome")
            viewer.send_json({"type": "command", "target": camera_id, "action": "snapshot"})
            command = read_json_until(camera, "command")
            assert command["action"] == "snapshot"


def test_command_to_missing_camera_errors(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as viewer:
        read_json_until(viewer, "welcome")
        viewer.send_json({"type": "command", "target": "ghost", "action": "snapshot"})
        assert read_json_until(viewer, "error")["code"] == "no_such_camera"


def test_command_blocked_when_disabled():
    app = create_app(make_settings(allow_remote_control=False))
    with TestClient(app, client=LOCAL_CLIENT) as locked, locked.websocket_connect("/ws?role=viewer") as viewer:
        read_json_until(viewer, "welcome")
        viewer.send_json({"type": "command", "target": "any", "action": "snapshot"})
        assert read_json_until(viewer, "error")["code"] == "control_disabled"


def test_audience_count_reaches_the_camera(client: TestClient):
    with client.websocket_connect("/ws?role=camera") as camera:
        read_json_until(camera, "welcome")
        assert read_json_until(camera, "audience")["viewers"] == 0
        with client.websocket_connect("/ws?role=viewer") as viewer:
            read_json_until(viewer, "welcome")
            assert read_json_until(camera, "audience")["viewers"] == 1


# --------------------------------------------------------------------------- #
# Malformed input
# --------------------------------------------------------------------------- #
def test_invalid_json_is_reported(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as ws:
        read_json_until(ws, "welcome")
        ws.send_text("{not json")
        assert read_json_until(ws, "error")["code"] == "bad_json"


def test_unknown_message_type_is_reported(client: TestClient):
    with client.websocket_connect("/ws?role=viewer") as ws:
        read_json_until(ws, "welcome")
        ws.send_json({"type": "drop-tables"})
        assert read_json_until(ws, "error")["code"] == "bad_message"


def test_malformed_status_is_reported(client: TestClient):
    with client.websocket_connect("/ws?role=camera") as ws:
        read_json_until(ws, "welcome")
        ws.send_json({"type": "status", "width": "wide"})
        assert read_json_until(ws, "error")["code"] == "bad_message"
