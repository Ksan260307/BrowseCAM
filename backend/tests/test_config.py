from __future__ import annotations

import ipaddress
from pathlib import Path

import pytest

from browsecam.config import (
    DEFAULT_ALLOWED_CIDRS,
    ConfigError,
    Settings,
    load_settings,
    parse_cidrs,
)


@pytest.fixture(autouse=True)
def clean_env(monkeypatch: pytest.MonkeyPatch):
    for key in list(__import__("os").environ):
        if key.startswith("BROWSECAM_"):
            monkeypatch.delenv(key, raising=False)


def test_defaults_are_lan_only():
    settings = load_settings()
    assert settings.enforce_lan_only is True
    assert settings.trust_forwarded_for is False
    assert settings.port == 8443
    assert len(settings.allowed_networks) == len(DEFAULT_ALLOWED_CIDRS)


def test_auth_disabled_without_passphrase():
    assert load_settings().auth_required is False


def test_passphrase_enables_auth(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BROWSECAM_PASSPHRASE", "hunter2")
    settings = load_settings()
    assert settings.auth_required is True
    assert settings.passphrase == "hunter2"


def test_blank_passphrase_is_treated_as_unset(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BROWSECAM_PASSPHRASE", "   ")
    assert load_settings().auth_required is False


def test_int_env_parsing(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BROWSECAM_PORT", "9000")
    monkeypatch.setenv("BROWSECAM_MAX_FPS", "24")
    settings = load_settings()
    assert settings.port == 9000
    assert settings.max_fps == 24


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("PORT", "not-a-number"),
        ("PORT", "70000"),
        ("MAX_FPS", "0"),
        ("ANALYSIS", "magic"),
        ("ALLOWED_CIDRS", "999.1.1.1/8"),
        ("ENFORCE_LAN_ONLY", "maybe"),
        ("ANALYSIS_INTERVAL", "abc"),
    ],
)
def test_invalid_env_raises(monkeypatch: pytest.MonkeyPatch, name: str, value: str):
    monkeypatch.setenv(f"BROWSECAM_{name}", value)
    with pytest.raises(ConfigError):
        load_settings()


def test_bool_env_accepts_common_spellings(monkeypatch: pytest.MonkeyPatch):
    for raw, expected in [("1", True), ("true", True), ("ON", True), ("0", False), ("no", False)]:
        monkeypatch.setenv("BROWSECAM_ENFORCE_LAN_ONLY", raw)
        assert load_settings().enforce_lan_only is expected


def test_allowed_cidrs_override(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BROWSECAM_ALLOWED_CIDRS", "192.168.1.0/24, 10.1.0.0/16")
    networks = load_settings().allowed_networks
    assert networks == (
        ipaddress.ip_network("192.168.1.0/24"),
        ipaddress.ip_network("10.1.0.0/16"),
    )


def test_empty_cidr_list_rejected(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("BROWSECAM_ALLOWED_CIDRS", " , ,")
    with pytest.raises(ConfigError):
        load_settings()


def test_parse_cidrs_skips_blanks():
    assert parse_cidrs("10.0.0.0/8,, 127.0.0.1/32 ") == [
        ipaddress.ip_network("10.0.0.0/8"),
        ipaddress.ip_network("127.0.0.1/32"),
    ]


def test_tls_paths(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.setenv("BROWSECAM_TLS_CERT", str(tmp_path / "c.pem"))
    monkeypatch.setenv("BROWSECAM_TLS_KEY", str(tmp_path / "k.pem"))
    settings = load_settings()
    assert settings.tls_enabled is True


def test_tls_needs_both_halves(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    monkeypatch.setenv("BROWSECAM_TLS_CERT", str(tmp_path / "c.pem"))
    assert load_settings().tls_enabled is False


def test_public_config_excludes_secrets():
    settings = Settings(passphrase="secret", secret_key="key")
    payload = settings.public_config()
    assert "secret" not in str(payload)
    assert "key" not in payload
    assert payload["authRequired"] is True
    assert payload["maxFps"] == settings.max_fps


def test_secret_key_is_random_by_default():
    assert Settings().secret_key != Settings().secret_key


def test_settings_are_frozen():
    with pytest.raises(Exception):
        Settings().port = 1  # type: ignore[misc]
