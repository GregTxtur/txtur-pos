from __future__ import annotations

import secrets

from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session

from ..auth import build_auth_url, complete_login, dev_user
from ..config import settings
from ..db import get_db
from ..templating import templates

router = APIRouter()


def _redirect_uri(request: Request) -> str:
    # Must match the redirect URI registered in Entra exactly.
    return f"{settings.base_url.rstrip('/')}/auth/callback"


def _safe_next(nxt: str | None) -> str:
    """Only allow same-app relative paths, and keep them under the mount prefix (e.g. /crm)."""
    root = settings.root_path.rstrip("/")
    nxt = (nxt or "").strip()
    if not nxt.startswith("/") or nxt.startswith("//"):
        nxt = "/"
    if root and not nxt.startswith(root + "/") and nxt != root:
        nxt = root + nxt
    return nxt or root or "/"


@router.get("/login", name="login")
def login(request: Request, next: str = "/", error: str | None = None):
    return templates.TemplateResponse(request, "login.html", {"next": next, "error": error,
                                                              "dev": settings.dev_auth_bypass})


@router.get("/auth/start", name="auth_start")
def auth_start(request: Request, next: str = "/", db: Session = Depends(get_db)):
    if settings.dev_auth_bypass:
        request.session["uid"] = dev_user(db).id
        return RedirectResponse(_safe_next(next), status_code=302)
    state = secrets.token_urlsafe(16)
    request.session["oauth_state"] = state
    request.session["next"] = next
    return RedirectResponse(build_auth_url(_redirect_uri(request), state), status_code=302)


@router.get("/auth/callback", name="auth_callback")
def auth_callback(request: Request, code: str | None = None, state: str | None = None,
                  error: str | None = None, error_description: str | None = None, db: Session = Depends(get_db)):
    if error or not code:
        return RedirectResponse(request.url_for("login").include_query_params(error=error_description or error or "Sign-in failed"), 302)
    if state != request.session.get("oauth_state"):
        return RedirectResponse(request.url_for("login").include_query_params(error="Sign-in expired, try again"), 302)
    user = complete_login(db, code, _redirect_uri(request))
    if not user:
        return RedirectResponse(request.url_for("login").include_query_params(
            error="Your Microsoft account signed in, but it isn't in a CRM group yet. Ask Greg to add you."), 302)
    nxt = request.session.get("next") or "/"
    request.session.clear()
    request.session["uid"] = user.id
    if user.has_role("bistro_richmond") and not user.has_role("admin"):
        return RedirectResponse(request.url_for("bistro"), status_code=302)
    return RedirectResponse(_safe_next(nxt), status_code=302)


@router.get("/logout", name="logout")
def logout(request: Request):
    request.session.clear()
    return RedirectResponse(request.url_for("login"), status_code=302)
