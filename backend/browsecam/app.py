"""Application factory."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import Request

from . import __version__
from .analysis import AnalysisPipeline, build_analyzer
from .config import Settings, load_settings
from .hub import Hub
from .middleware import LanGuardMiddleware, OriginGuardMiddleware, SecurityHeadersMiddleware
from .routes import api, ws
from .security import RateLimiter

logger = logging.getLogger(__name__)


def build_pipeline(settings: Settings) -> AnalysisPipeline:
    analyzer = build_analyzer(settings.analysis_mode, threshold=settings.motion_threshold)
    return AnalysisPipeline(analyzer, interval=settings.analysis_interval)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the ASGI app. Pass ``settings`` in tests to avoid touching env."""
    resolved = settings or load_settings()

    app = FastAPI(
        title="BrowseCAM",
        version=__version__,
        description="LAN-only browser surveillance camera hub",
        docs_url=None,  # No Swagger UI: it needs a CDN and widens the attack surface.
        redoc_url=None,
        openapi_url=None,
    )
    app.state.settings = resolved
    app.state.hub = Hub(resolved, build_pipeline(resolved))
    app.state.login_limiter = RateLimiter(
        limit=resolved.login_attempts,
        window_seconds=float(resolved.login_window_seconds),
    )

    app.include_router(api.router)
    app.include_router(ws.router)

    _install_error_handlers(app)
    _install_static(app, resolved)

    # add_middleware prepends, so the last one added is the outermost. Security
    # headers go outermost to cover rejections from the guards below it.
    app.add_middleware(LanGuardMiddleware, settings=resolved)
    app.add_middleware(OriginGuardMiddleware, settings=resolved)
    app.add_middleware(SecurityHeadersMiddleware, settings=resolved)

    if not resolved.auth_required:
        logger.warning("BROWSECAM_PASSPHRASE is unset: anyone on the local network can view the cameras.")
    return app


def _install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        detail: Any = exc.detail
        body = detail if isinstance(detail, dict) else {"error": "http_error", "message": str(detail)}
        return JSONResponse(body, status_code=exc.status_code, headers=getattr(exc, "headers", None))

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(
            {"error": "invalid_request", "message": "request body failed validation"},
            status_code=422,
        )


def _install_static(app: FastAPI, settings: Settings) -> None:
    """Serve the built SPA, falling back to ``index.html`` for client routes."""
    static_dir: Path | None = settings.static_dir
    if static_dir is None or not static_dir.is_dir():

        @app.get("/", include_in_schema=False)
        async def missing_ui() -> PlainTextResponse:
            return PlainTextResponse(
                "BrowseCAM API is running, but the web UI has not been built.\n"
                "Run `npm --prefix frontend run build` first.\n",
                status_code=200,
            )

        return

    index = static_dir / "index.html"
    assets = static_dir / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=assets), name="assets")

    @app.get("/", include_in_schema=False)
    async def spa_root() -> FileResponse:
        return FileResponse(index)

    @app.get("/{path:path}", include_in_schema=False)
    async def spa_fallback(path: str) -> FileResponse:
        candidate = (static_dir / path).resolve()
        # Path traversal guard: only files genuinely inside static_dir are served.
        if candidate.is_file() and candidate.is_relative_to(static_dir.resolve()):
            return FileResponse(candidate)
        return FileResponse(index)
