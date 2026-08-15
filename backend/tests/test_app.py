from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from browsecam.app import build_pipeline, create_app

from .conftest import LOCAL_CLIENT, make_settings


def test_app_state_is_wired():
    settings = make_settings()
    app = create_app(settings)
    assert app.state.settings is settings
    assert app.state.hub.settings is settings
    assert app.state.login_limiter.limit == settings.login_attempts


def test_build_pipeline_follows_settings():
    assert build_pipeline(make_settings()).enabled is False
    assert build_pipeline(make_settings(analysis_mode="size")).enabled is True


def test_placeholder_page_when_ui_is_missing(client: TestClient):
    response = client.get("/")
    assert response.status_code == 200
    assert "has not been built" in response.text


def test_static_index_is_served(static_site: Path):
    app = create_app(make_settings(static_dir=static_site))
    with TestClient(app, client=LOCAL_CLIENT) as site:
        assert "BrowseCAM" in site.get("/").text
        assert site.get("/assets/app.js").status_code == 200
        assert "Disallow" in site.get("/robots.txt").text


def test_unknown_path_falls_back_to_the_spa(static_site: Path):
    app = create_app(make_settings(static_dir=static_site))
    with TestClient(app, client=LOCAL_CLIENT) as site:
        response = site.get("/cameras/kitchen")
        assert response.status_code == 200
        assert "<!doctype html>" in response.text


def test_path_traversal_falls_back_instead_of_leaking(static_site: Path):
    app = create_app(make_settings(static_dir=static_site))
    with TestClient(app, client=LOCAL_CLIENT) as site:
        response = site.get("/../../etc/passwd")
        assert response.status_code in (200, 404)
        assert "root:" not in response.text


def test_api_routes_win_over_the_spa_fallback(static_site: Path):
    app = create_app(make_settings(static_dir=static_site))
    with TestClient(app, client=LOCAL_CLIENT) as site:
        assert site.get("/api/health").json()["status"] == "ok"


def test_validation_errors_use_the_shared_error_shape():
    app = create_app(make_settings(passphrase="x"))
    with TestClient(app, client=LOCAL_CLIENT) as strict:
        body = strict.post("/api/auth/login", json={"nope": 1}).json()
        assert body == {"error": "invalid_request", "message": "request body failed validation"}
