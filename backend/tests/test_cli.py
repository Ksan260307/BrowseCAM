from __future__ import annotations

from pathlib import Path

import pytest

from browsecam.cli import apply_overrides, banner, build_parser, main, resolve_tls

from .conftest import make_settings


def parse(*argv: str):
    return build_parser().parse_args(list(argv))


def test_defaults_change_nothing():
    settings = make_settings()
    assert apply_overrides(settings, parse()) == settings


def test_host_and_port_overrides():
    updated = apply_overrides(make_settings(), parse("--host", "127.0.0.1", "--port", "9999"))
    assert updated.host == "127.0.0.1"
    assert updated.port == 9999


def test_passphrase_override_enables_auth():
    updated = apply_overrides(make_settings(), parse("--passphrase", "sesame"))
    assert updated.auth_required is True


def test_no_auth_clears_the_passphrase():
    updated = apply_overrides(make_settings(passphrase="sesame"), parse("--no-auth"))
    assert updated.auth_required is False


def test_analysis_and_fps_overrides():
    updated = apply_overrides(make_settings(), parse("--analysis", "pixel", "--max-fps", "5"))
    assert updated.analysis_mode == "pixel"
    assert updated.max_fps == 5


def test_static_and_log_level_overrides(tmp_path: Path):
    updated = apply_overrides(make_settings(), parse("--static", str(tmp_path), "--log-level", "DEBUG"))
    assert updated.static_dir == tmp_path
    assert updated.log_level == "debug"


def test_cert_and_key_enable_tls(tmp_path: Path):
    updated = apply_overrides(
        make_settings(),
        parse("--cert", str(tmp_path / "c.pem"), "--key", str(tmp_path / "k.pem")),
    )
    assert updated.tls_enabled is True


def test_invalid_analysis_choice_is_rejected():
    with pytest.raises(SystemExit):
        parse("--analysis", "teleport")


def test_resolve_tls_is_a_noop_without_the_flag():
    settings = make_settings()
    assert resolve_tls(settings, want_tls=False) is settings


def test_resolve_tls_keeps_existing_paths(tmp_path: Path):
    settings = make_settings(tls_certfile=tmp_path / "c.pem", tls_keyfile=tmp_path / "k.pem")
    assert resolve_tls(settings, want_tls=True) is settings


def test_banner_reports_the_configuration():
    text = banner(make_settings(passphrase="x", analysis_mode="size", port=1234))
    assert "BrowseCAM" in text
    assert "https://localhost:1234/" not in text  # no TLS configured
    assert "http://localhost:1234/" in text
    assert "passphrase" in text
    assert "size" in text


def test_banner_warns_when_auth_is_off():
    assert "DISABLED" in banner(make_settings())


def test_resolve_tls_generates_a_certificate(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    pytest.importorskip("cryptography")
    monkeypatch.setattr("browsecam.tls.default_cert_dir", lambda: tmp_path)
    updated = resolve_tls(make_settings(), want_tls=True)
    assert updated.tls_enabled is True
    assert updated.tls_certfile is not None and updated.tls_certfile.exists()


def test_resolve_tls_exits_without_cryptography(monkeypatch: pytest.MonkeyPatch):
    def explode(*_args, **_kwargs):
        from browsecam.tls import TLSUnavailable

        raise TLSUnavailable("no cryptography here")

    monkeypatch.setattr("browsecam.tls.ensure_self_signed", explode)
    with pytest.raises(SystemExit):
        resolve_tls(make_settings(), want_tls=True)


def test_main_builds_the_app_and_starts_uvicorn(monkeypatch: pytest.MonkeyPatch):
    captured: dict = {}

    def fake_run(app, **kwargs):
        captured["app"] = app
        captured["kwargs"] = kwargs

    import uvicorn

    monkeypatch.setattr(uvicorn, "run", fake_run)
    monkeypatch.setenv("BROWSECAM_PASSPHRASE", "cli-test")

    assert main(["--port", "8888", "--no-auth", "--analysis", "size"]) == 0
    assert captured["kwargs"]["port"] == 8888
    assert captured["kwargs"]["ssl_certfile"] is None
    assert captured["app"].state.settings.analysis_mode == "size"
    assert captured["app"].state.settings.auth_required is False


def test_banner_shows_tls_when_enabled(tmp_path: Path):
    settings = make_settings(tls_certfile=tmp_path / "c.pem", tls_keyfile=tmp_path / "k.pem")
    text = banner(settings)
    assert "https://localhost:" in text
    assert "TLS        : on" in text
