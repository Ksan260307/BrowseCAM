from __future__ import annotations

import ipaddress

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from browsecam.app import create_app
from browsecam.middleware import header_value

from .conftest import LOCAL_CLIENT, make_settings

REMOTE_CLIENT = ("203.0.113.9", 4321)


def test_header_value_is_case_insensitive():
    scope = {"headers": [(b"Content-Type", b"application/json")]}
    assert header_value(scope, "content-type") == "application/json"
    assert header_value(scope, "missing") is None


# --------------------------------------------------------------------------- #
# LAN gate
# --------------------------------------------------------------------------- #
def test_non_lan_http_request_is_blocked():
    app = create_app(make_settings())
    with TestClient(app, client=REMOTE_CLIENT) as remote:
        response = remote.get("/api/health")
        assert response.status_code == 403
        assert response.json()["error"] == "outside_lan"


def test_non_lan_websocket_is_blocked():
    app = create_app(make_settings())
    with TestClient(app, client=REMOTE_CLIENT) as remote, pytest.raises(WebSocketDisconnect):
        with remote.websocket_connect("/ws?role=viewer"):
            pass


def test_lan_request_passes():
    app = create_app(make_settings())
    with TestClient(app, client=("192.168.4.4", 5000)) as lan:
        assert lan.get("/api/health").status_code == 200


def test_custom_allowlist_narrows_access():
    settings = make_settings(allowed_networks=(ipaddress.ip_network("192.168.7.0/24"),))
    app = create_app(settings)
    with TestClient(app, client=("192.168.7.8", 1)) as inside:
        assert inside.get("/api/health").status_code == 200
    with TestClient(app, client=("192.168.8.8", 1)) as outside:
        assert outside.get("/api/health").status_code == 403


def test_gate_can_be_disabled():
    app = create_app(make_settings(enforce_lan_only=False))
    with TestClient(app, client=REMOTE_CLIENT) as remote:
        assert remote.get("/api/health").status_code == 200


def test_forwarded_for_cannot_spoof_the_gate():
    app = create_app(make_settings())
    with TestClient(app, client=REMOTE_CLIENT) as remote:
        response = remote.get("/api/health", headers={"X-Forwarded-For": "192.168.1.1"})
        assert response.status_code == 403


def test_forwarded_for_is_honoured_when_trusted():
    app = create_app(make_settings(trust_forwarded_for=True))
    with TestClient(app, client=REMOTE_CLIENT) as proxied:
        response = proxied.get("/api/health", headers={"X-Forwarded-For": "192.168.1.1"})
        assert response.status_code == 200


# --------------------------------------------------------------------------- #
# Origin gate
# --------------------------------------------------------------------------- #
def test_cross_origin_post_is_blocked(client: TestClient):
    response = client.post(
        "/api/auth/login",
        json={"passphrase": "x"},
        headers={"Origin": "https://evil.example"},
    )
    assert response.status_code == 403
    assert response.json()["error"] == "bad_origin"


def test_same_origin_post_is_allowed(client: TestClient):
    response = client.post(
        "/api/auth/login",
        json={"passphrase": "x"},
        headers={"Origin": "http://testserver"},
    )
    assert response.status_code == 200


def test_cross_origin_websocket_is_blocked(client: TestClient):
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect("/ws?role=viewer", headers={"Origin": "https://evil.example"}):
            pass


def test_same_origin_websocket_is_allowed(client: TestClient):
    with client.websocket_connect("/ws?role=viewer", headers={"Origin": "http://testserver"}) as ws:
        assert ws.receive_json()["type"] == "welcome"


def test_cross_origin_get_is_allowed(client: TestClient):
    # GETs are safe and are additionally protected by the SameSite cookie.
    response = client.get("/api/health", headers={"Origin": "https://evil.example"})
    assert response.status_code == 200


# --------------------------------------------------------------------------- #
# Header hardening
# --------------------------------------------------------------------------- #
def test_headers_added_to_error_responses():
    app = create_app(make_settings())
    with TestClient(app, client=REMOTE_CLIENT) as remote:
        assert remote.get("/api/health").headers["x-content-type-options"] == "nosniff"


def test_hsts_added_when_tls_configured(tmp_path):
    settings = make_settings(tls_certfile=tmp_path / "c.pem", tls_keyfile=tmp_path / "k.pem")
    app = create_app(settings)
    with TestClient(app, client=LOCAL_CLIENT) as tls_client:
        assert "strict-transport-security" in tls_client.get("/api/health").headers
