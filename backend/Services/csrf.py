"""Double-submit CSRF cookie for cookie-authenticated mutating requests."""

from __future__ import annotations

import hmac
import os
import secrets

from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

from Authentication.jwt_handler import ACCESS_TOKEN_EXPIRE_MINUTES, AUTH_COOKIE_NAME
from Services.runtime_env import cookie_secure, csrf_protection_enabled, auth_cookie_domain

CSRF_COOKIE_NAME = "jod_csrf"
CSRF_HEADER_NAME = "x-csrf-token"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS", "TRACE"}
EXEMPT_PATHS = {
    "/health",
    "/health/ready",
    "/api/health",
    "/docs",
    "/redoc",
    "/openapi.json",
    "/api/auth/login",
    "/api/auth/register",
    "/api/auth/google",
    "/api/auth/google/url",
    "/api/auth/google/config",
    "/api/auth/turnstile/config",
    "/api/auth/forgot-password",
    "/api/auth/check",
    "/api/auth/verify-reset-otp",
    "/api/auth/reset-password",
    "/api/auth/guest/phone-otp",
    "/api/auth/guest/phone-verify",
    "/api/auth/guest/continue",
    "/api/landing/action-360/create-order",
    "/api/landing/action-360/verify-payment",
    "/api/auth/logout",
    "/api/whatsapp/webhook",
    "/api/webhooks/interakt",
}


def new_csrf_token() -> str:
    return secrets.token_urlsafe(32)


def _cookie_kwargs() -> dict:
    kwargs = {
        "path": "/",
        "samesite": "lax",
        "secure": cookie_secure(),
    }
    domain = auth_cookie_domain()
    if domain:
        kwargs["domain"] = domain
    return kwargs


def set_csrf_cookie(response: Response, token: str | None = None) -> str:
    value = token or new_csrf_token()
    response.set_cookie(
        key=CSRF_COOKIE_NAME,
        value=value,
        httponly=False,
        max_age=ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        **_cookie_kwargs(),
    )
    return value


def clear_csrf_cookie(response: Response) -> None:
    kwargs = _cookie_kwargs()
    response.delete_cookie(
        key=CSRF_COOKIE_NAME,
        httponly=False,
        **kwargs,
    )


def _exempt(path: str) -> bool:
    if path in EXEMPT_PATHS:
        return True
    if path.startswith("/api/whatsapp/"):
        return True
    if path.startswith("/api/webhooks/"):
        return True
    if path.startswith("/api/auth/google"):
        return True
    if path.startswith("/api/volunteers/portal/"):
        return True
    if path.startswith("/portal/"):
        return True
    return False


class CookieCsrfMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if not csrf_protection_enabled():
            return await call_next(request)
        if request.method.upper() in SAFE_METHODS or _exempt(request.url.path):
            return await call_next(request)
        if not request.cookies.get(AUTH_COOKIE_NAME):
            return await call_next(request)
        auth = (request.headers.get("authorization") or "").strip()
        if auth.lower().startswith("bearer ") and len(auth) > 12:
            bearer = auth.split(" ", 1)[1].strip()
            if bearer and bearer != request.cookies.get(AUTH_COOKIE_NAME):
                return await call_next(request)
        # Same-site browser navigations/fetches (jodevents.com → api.jodevents.com) are
        # already protected by SameSite cookies; do not require a readable CSRF cookie.
        fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if fetch_site in ("same-origin", "same-site"):
            return await call_next(request)
        cookie_token = request.cookies.get(CSRF_COOKIE_NAME) or ""
        header_token = request.headers.get(CSRF_HEADER_NAME) or ""
        # compare_digest raises on length mismatch → opaque HTTP 500 / Failed to fetch.
        tokens_ok = bool(cookie_token) and bool(header_token) and len(cookie_token) == len(header_token)
        if not tokens_ok or not hmac.compare_digest(cookie_token, header_token):
            return JSONResponse(status_code=403, content={"detail": "CSRF validation failed."})
        return await call_next(request)
