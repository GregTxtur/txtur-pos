from __future__ import annotations

from fastapi import Depends, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session

from .auth import dev_user
from .config import settings
from .db import get_db
from .models import User


class BistroHome(Exception):
    pass


class LoginRequired(Exception):
    pass


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    uid = request.session.get("uid")
    user = db.get(User, uid) if uid else None
    if user is None and settings.dev_auth_bypass:
        user = dev_user(db)
        request.session["uid"] = user.id
    if user is None or not user.active:
        raise LoginRequired()
    request.state.user = user
    if user.has_role("bistro_richmond") and not user.has_role("admin"):
        route = request.scope.get("route")
        name = getattr(route, "name", "")
        if name == "home":
            raise BistroHome()
        if name not in {"bistro", "bistro_event_status", "bistro_guest_export"}:
            raise HTTPException(403, "This account is limited to Richmond Bistro.")
    return user


def require_role(*roles: str):
    def _dep(user: User = Depends(current_user)) -> User:
        if not user.has_role(*roles):
            raise HTTPException(403, "You don't have access to that.")
        return user
    return _dep


def login_redirect(request: Request) -> RedirectResponse:
    nxt = request.url.path
    if request.url.query:
        nxt += "?" + request.url.query
    return RedirectResponse(request.url_for("login").include_query_params(next=nxt), status_code=302)
