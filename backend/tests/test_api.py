from __future__ import annotations

from fastapi.testclient import TestClient

from browsecam import __version__
from browsecam.app import create_app
from browsecam.routes.api import SESSION_COOKIE

from .conftest import LOCAL_CLIENT, PASSPHRASE, make_settings


# --------------------------------------------------------------------------- #
# Public endpoints
# --------------------------------------------------------------------------- #
def test_health(client: TestClient):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "version": __version__}


def test_config_is_public_and_secret_free(auth_client: TestClient):
    payload = auth_client.get("/api/config").json()
    assert payload["authRequired"] is True
    assert payload["authenticated"] is False
    assert PASSPHRASE not in str(payload)


def test_config_reports_limits(client: TestClient):
    payload = client.get("/api/config").json()
    assert payload["maxCameras"] == 3
    assert payload["maxViewers"] == 4
    assert payload["analysisMode"] == "off"


def test_security_headers_present(client: TestClient):
    headers = client.get("/api/health").headers
    assert headers["x-frame-options"] == "DENY"
    assert headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in headers["content-security-policy"]
    assert headers["referrer-policy"] == "no-referrer"


def test_openapi_and_docs_are_disabled(client: TestClient):
    # The SPA fallback is absent in tests, so a disabled doc route 404s.
    assert client.get("/openapi.json").status_code == 404
    assert client.get("/docs").status_code == 404


# --------------------------------------------------------------------------- #
# Auth off
# --------------------------------------------------------------------------- #
def test_endpoints_open_when_auth_disabled(client: TestClient):
    assert client.get("/api/session").json() == {"authenticated": True}
    assert client.get("/api/cameras").status_code == 200
    assert client.get("/api/stats").status_code == 200
    assert client.get("/api/events").json() == {"events": []}


def test_login_is_a_noop_when_auth_disabled(client: TestClient):
    response = client.post("/api/auth/login", json={"passphrase": "anything"})
    assert response.status_code == 200
    assert response.json() == {"authenticated": True}


# --------------------------------------------------------------------------- #
# Auth on
# --------------------------------------------------------------------------- #
def test_protected_endpoints_require_login(auth_client: TestClient):
    for path in ("/api/cameras", "/api/stats", "/api/events"):
        response = auth_client.get(path)
        assert response.status_code == 401
        assert response.json()["error"] == "unauthenticated"


def test_login_sets_a_hardened_cookie(auth_client: TestClient):
    response = auth_client.post("/api/auth/login", json={"passphrase": PASSPHRASE})
    assert response.status_code == 200
    assert response.json() == {"authenticated": True}
    cookie_header = response.headers["set-cookie"]
    assert "HttpOnly" in cookie_header
    assert "SameSite=strict" in cookie_header
    assert SESSION_COOKIE in auth_client.cookies


def test_login_unlocks_protected_endpoints(auth_client: TestClient):
    auth_client.post("/api/auth/login", json={"passphrase": PASSPHRASE})
    assert auth_client.get("/api/cameras").status_code == 200
    assert auth_client.get("/api/session").json() == {"authenticated": True}


def test_wrong_passphrase_rejected(auth_client: TestClient):
    response = auth_client.post("/api/auth/login", json={"passphrase": "nope"})
    assert response.status_code == 401
    assert response.json()["error"] == "bad_passphrase"
    assert SESSION_COOKIE not in auth_client.cookies


def test_logout_clears_the_session(auth_client: TestClient):
    auth_client.post("/api/auth/login", json={"passphrase": PASSPHRASE})
    auth_client.post("/api/auth/logout")
    assert auth_client.get("/api/cameras").status_code == 401


def test_forged_cookie_is_rejected(auth_client: TestClient):
    auth_client.cookies.set(SESSION_COOKIE, "b3BlcmF0b3I.99999999999.forged")
    assert auth_client.get("/api/cameras").status_code == 401


def test_login_validates_the_body(auth_client: TestClient):
    assert auth_client.post("/api/auth/login", json={}).status_code == 422
    assert auth_client.post("/api/auth/login", json={"passphrase": ""}).status_code == 422
    assert auth_client.post("/api/auth/login", json={"passphrase": "x" * 500}).status_code == 422
    assert auth_client.post("/api/auth/login", json={"passphrase": "a", "admin": True}).status_code == 422


def test_secure_cookie_flag_follows_settings():
    app = create_app(make_settings(passphrase=PASSPHRASE, cookie_secure=True))
    with TestClient(app, client=LOCAL_CLIENT) as secure_client:
        response = secure_client.post("/api/auth/login", json={"passphrase": PASSPHRASE})
        assert "Secure" in response.headers["set-cookie"]


# --------------------------------------------------------------------------- #
# Brute-force protection
# --------------------------------------------------------------------------- #
def test_login_attempts_are_rate_limited():
    app = create_app(make_settings(passphrase=PASSPHRASE, login_attempts=3))
    with TestClient(app, client=LOCAL_CLIENT) as limited:
        for _ in range(3):
            assert limited.post("/api/auth/login", json={"passphrase": "wrong"}).status_code == 401
        blocked = limited.post("/api/auth/login", json={"passphrase": "wrong"})
        assert blocked.status_code == 429
        assert blocked.json()["error"] == "rate_limited"
        assert "Retry-After" in blocked.headers
        # Even the correct passphrase is refused while the limiter is hot.
        assert limited.post("/api/auth/login", json={"passphrase": PASSPHRASE}).status_code == 429


# --------------------------------------------------------------------------- #
# Roster / stats content
# --------------------------------------------------------------------------- #
def test_cameras_endpoint_reflects_the_hub(client: TestClient):
    payload = client.get("/api/cameras").json()
    assert payload == {"type": "roster", "cameras": [], "viewerCount": 0, "peerCount": 0}


def test_stats_endpoint_shape(client: TestClient):
    payload = client.get("/api/stats").json()
    assert payload["cameras"] == 0
    assert payload["analysis"]["enabled"] is False
