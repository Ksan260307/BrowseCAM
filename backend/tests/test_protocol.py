from __future__ import annotations

import pytest

from browsecam.protocol import (
    HEADER_SIZE,
    MAGIC,
    CameraStatus,
    CommandMessage,
    PingMessage,
    ProtocolError,
    SubscribeMessage,
    decode_frame,
    encode_frame,
    error_message,
    looks_like_jpeg,
    parse_client_message,
    welcome_message,
)

JPEG = b"\xff\xd8\xff\xe0payload\xff\xd9"


# --------------------------------------------------------------------------- #
# Binary codec
# --------------------------------------------------------------------------- #
def test_frame_roundtrip():
    frame = decode_frame(encode_frame("abc123", JPEG))
    assert frame.peer_id == "abc123"
    assert frame.payload == JPEG


def test_frame_header_layout():
    wire = encode_frame("ab", JPEG)
    assert wire[0] == MAGIC
    assert wire[1] == 1
    assert wire[2] == 2
    assert wire[HEADER_SIZE : HEADER_SIZE + 2] == b"ab"


def test_frame_overhead_is_small():
    assert len(encode_frame("0123456789abcdef", JPEG)) - len(JPEG) == HEADER_SIZE + 16


def test_encode_rejects_oversized_peer_id():
    with pytest.raises(ProtocolError):
        encode_frame("x" * 200, JPEG)


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"\xbc",
        b"\x00\x01\x02payload",  # wrong magic
        bytes((MAGIC, 99, 0)) + JPEG,  # unsupported version
        bytes((MAGIC, 1, 40)) + b"short",  # truncated id
        bytes((MAGIC, 1, 2)) + b"ab",  # no payload
    ],
)
def test_decode_rejects_bad_frames(data: bytes):
    with pytest.raises(ProtocolError):
        decode_frame(data)


def test_looks_like_jpeg():
    assert looks_like_jpeg(JPEG) is True
    assert looks_like_jpeg(b"\x89PNG\r\n\x1a\n") is False
    assert looks_like_jpeg(b"\xff\xd8") is False  # no end marker
    assert looks_like_jpeg(b"") is False


# --------------------------------------------------------------------------- #
# Control messages
# --------------------------------------------------------------------------- #
def test_parse_status_message():
    message = parse_client_message(
        {"type": "status", "name": "Front door", "width": 640, "height": 480, "fps": 10, "videoEnabled": False}
    )
    assert isinstance(message, CameraStatus)
    assert message.name == "Front door"
    assert message.video_enabled is False


def test_status_name_is_sanitised_and_clamped():
    raw = "\u0000hidden control chars\u0007" + "x" * 60
    message = CameraStatus.model_validate({"type": "status", "name": raw})
    assert "\u0000" not in message.name
    assert "\u0007" not in message.name
    assert len(message.name) <= 48


def test_status_rejects_absurd_resolution():
    with pytest.raises(ProtocolError):
        parse_client_message({"type": "status", "width": 99999})


def test_status_rejects_unknown_fields():
    with pytest.raises(ProtocolError):
        parse_client_message({"type": "status", "rootkit": True})


def test_parse_subscribe_message():
    message = parse_client_message({"type": "subscribe", "cameraIds": ["a", "", "b", "x" * 200]})
    assert isinstance(message, SubscribeMessage)
    assert message.camera_ids == ["a", "b"]


def test_parse_command_message():
    message = parse_client_message({"type": "command", "target": "cam1", "action": "torch", "value": True})
    assert isinstance(message, CommandMessage)
    assert message.action == "torch"
    assert message.value is True


def test_command_rejects_unknown_action():
    with pytest.raises(ProtocolError):
        parse_client_message({"type": "command", "target": "cam1", "action": "rm -rf"})


def test_command_string_value_is_clamped():
    message = CommandMessage.model_validate(
        {"type": "command", "target": "cam1", "action": "rename", "value": "n" * 500}
    )
    assert len(str(message.value)) == 64


def test_parse_ping():
    assert isinstance(parse_client_message({"type": "ping", "t": 12.5}), PingMessage)


@pytest.mark.parametrize("raw", ["not a dict", 42, None, [], {"type": "explode"}, {}])
def test_parse_rejects_unknown_messages(raw):
    with pytest.raises(ProtocolError):
        parse_client_message(raw)


def test_server_message_helpers():
    assert welcome_message("id", "camera", {"maxFps": 10}) == {
        "type": "welcome",
        "peerId": "id",
        "role": "camera",
        "config": {"maxFps": 10},
    }
    assert error_message("code", "msg")["type"] == "error"
