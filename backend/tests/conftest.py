"""Shared fixtures."""

from __future__ import annotations

import ipaddress
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from browsecam.app import create_app
from browsecam.config import Settings

#: TestClient's default client host ("testclient") is not an IP, so it would be
#: rejected by the LAN gate. Pretending to be loopback keeps the gate active.
LOCAL_CLIENT = ("127.0.0.1", 51234)

PASSPHRASE = "correct-horse-battery"


def make_settings(**overrides: object) -> Settings:
    base = Settings(
        allowed_networks=(ipaddress.ip_network("127.0.0.0/8"), ipaddress.ip_network("192.168.0.0/16")),
        secret_key="test-secret-key",
        cookie_secure=False,
        static_dir=None,
        max_cameras=3,
        max_viewers=4,
        max_connections_per_ip=10,
        max_fps=60,
    )
    return replace(base, **overrides)  # type: ignore[arg-type]


@pytest.fixture
def settings() -> Settings:
    return make_settings()


@pytest.fixture
def auth_settings() -> Settings:
    return make_settings(passphrase=PASSPHRASE)


@pytest.fixture
def client(settings: Settings):
    app = create_app(settings)
    with TestClient(app, client=LOCAL_CLIENT) as test_client:
        yield test_client


@pytest.fixture
def auth_client(auth_settings: Settings):
    app = create_app(auth_settings)
    with TestClient(app, client=LOCAL_CLIENT) as test_client:
        yield test_client


@pytest.fixture
def jpeg() -> bytes:
    """A payload that passes the JPEG magic-number check."""
    return b"\xff\xd8\xff\xe0" + b"BrowseCAM test frame" * 4 + b"\xff\xd9"


@pytest.fixture
def static_site(tmp_path: Path) -> Path:
    root = tmp_path / "site"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<!doctype html><title>BrowseCAM</title>", encoding="utf-8")
    (root / "assets" / "app.js").write_text("console.log('hi')", encoding="utf-8")
    (root / "robots.txt").write_text("User-agent: *\nDisallow: /", encoding="utf-8")
    return root
