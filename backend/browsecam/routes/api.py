"""JSON API: session handling, roster, stats."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from .. import __version__
from ..config import Settings
from ..hub import Hub
from ..security import RateLimiter, TokenError, check_passphrase, client_ip, sign_token, verify_token

logger = logging.getLogger(__name__)

SESSION_COOKIE = "bc_session"

router = APIRouter(prefix="/api", tags=["api"])


# --------------------------------------------------------------------------- #
# Dependencies
# --------------------------------------------------------------------------- #
def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_hub(request: Request) -> Hub:
    return request.app.state.hub


def get_login_limiter(request: Request) -> RateLimiter:
    return request.app.state.login_limiter


def is_authenticated(request: Request, settings: Settings) -> bool:
    """True when the caller may use the hub."""
    if not settings.auth_required:
        return True
    try:
        verify_token(settings.secret_key, request.cookies.get(SESSION_COOKIE))
    except TokenError:
        return False
    return True


def require_auth(request: Request, settings: Settings = Depends(get_settings)) -> None:
    if not is_authenticated(request, settings):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"error": "unauthenticated", "message": "login required"},
        )


# --------------------------------------------------------------------------- #
# Models
# --------------------------------------------------------------------------- #
class LoginRequest(BaseModel):
    model_config = {"extra": "forbid"}

    passphrase: str = Field(min_length=1, max_length=256)


class LoginResponse(BaseModel):
    authenticated: bool


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #
@router.get("/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "version": __version__}


@router.get("/config")
def config(request: Request, settings: Settings = Depends(get_settings)) -> dict[str, Any]:
    """Public client bootstrap -- never includes secrets."""
    payload = settings.public_config()
    payload["authenticated"] = is_authenticated(request, settings)
    return payload


@router.get("/session")
def session(request: Request, settings: Settings = Depends(get_settings)) -> LoginResponse:
    return LoginResponse(authenticated=is_authenticated(request, settings))


@router.post("/auth/login")
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    settings: Settings = Depends(get_settings),
    limiter: RateLimiter = Depends(get_login_limiter),
) -> LoginResponse:
    if not settings.auth_required:
        return LoginResponse(authenticated=True)

    peer = request.client.host if request.client else None
    ip = client_ip(peer, trust_forwarded_for=settings.trust_forwarded_for)
    key = str(ip) if ip else "unknown"
    if not limiter.allow(key):
        retry = int(limiter.retry_after(key)) + 1
        logger.warning("login rate limit hit for %s", key)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={"error": "rate_limited", "message": "too many attempts"},
            headers={"Retry-After": str(retry)},
        )

    if not check_passphrase(settings.passphrase, payload.passphrase):
        logger.warning("failed login from %s", key)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"error": "bad_passphrase", "message": "passphrase does not match"},
        )

    token = sign_token(settings.secret_key, "operator", settings.session_ttl_seconds)
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=settings.session_ttl_seconds,
        httponly=True,
        samesite="strict",
        secure=settings.cookie_secure,
        path="/",
    )
    return LoginResponse(authenticated=True)


@router.post("/auth/logout")
def logout(response: Response) -> LoginResponse:
    response.delete_cookie(SESSION_COOKIE, path="/")
    return LoginResponse(authenticated=False)


@router.get("/cameras", dependencies=[Depends(require_auth)])
def cameras(hub: Hub = Depends(get_hub)) -> dict[str, Any]:
    return hub.roster_payload()


@router.get("/stats", dependencies=[Depends(require_auth)])
def stats(hub: Hub = Depends(get_hub)) -> dict[str, Any]:
    return hub.stats()


@router.get("/events", dependencies=[Depends(require_auth)])
def events(hub: Hub = Depends(get_hub)) -> dict[str, Any]:
    return {"events": hub.recent_events()}
