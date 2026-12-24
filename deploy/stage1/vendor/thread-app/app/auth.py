"""Entra ID (Microsoft 365) sign-in via MSAL, role mapping from security groups,
and per-user Graph token cache (encrypted) for Outlook features."""
from __future__ import annotations

import base64
import hashlib
import json
import logging

import httpx
import msal
from cryptography.fernet import Fernet
from sqlalchemy.orm import Session

from .config import settings
from .models import User, utcnow

log = logging.getLogger(__name__)

AUTHORITY = f"https://login.microsoftonline.com/{settings.entra_tenant_id}"
# Delegated scopes. Graph scopes are requested at sign-in so one consent covers the MVP.
SCOPES = ["User.Read", "Mail.Read", "Mail.ReadWrite", "Calendars.ReadWrite", "GroupMember.Read.All"]
GRAPH = "https://graph.microsoft.com/v1.0"

_fernet = Fernet(base64.urlsafe_b64encode(hashlib.sha256(settings.secret_key.encode()).digest()))


def _encrypt(s: str) -> str:
    return _fernet.encrypt(s.encode()).decode()


def _decrypt(s: str) -> str:
    return _fernet.decrypt(s.encode()).decode()


def _msal_app(cache: msal.SerializableTokenCache | None = None) -> msal.ConfidentialClientApplication:
    return msal.ConfidentialClientApplication(
        settings.entra_client_id,
        authority=AUTHORITY,
        client_credential=settings.entra_client_secret,
        token_cache=cache,
    )


def build_auth_url(redirect_uri: str, state: str) -> str:
    return _msal_app().get_authorization_request_url(SCOPES, state=state, redirect_uri=redirect_uri, prompt="select_account")


GROUP_ROLE_MAP = {
    settings.entra_group_admin: "admin",
    settings.entra_group_sales: "sales",
    settings.entra_group_ops: "ops",
    settings.entra_group_marketing: "marketing",
    settings.entra_group_readonly: "readonly",
}


def _roles_from_groups(group_names_or_ids: list[str]) -> list[str]:
    roles = []
    if settings.entra_group_bistro_richmond and settings.entra_group_bistro_richmond in group_names_or_ids:
        roles.append("bistro_richmond")
    for g in group_names_or_ids:
        r = GROUP_ROLE_MAP.get(g)
        if r and r not in roles:
            roles.append(r)
    return roles


def _fetch_group_names(access_token: str) -> list[str]:
    """Names of the security groups the signed-in user belongs to (needs GroupMember.Read.All)."""
    names: list[str] = []
    url = f"{GRAPH}/me/memberOf/microsoft.graph.group?$select=displayName,id&$top=999"
    try:
        with httpx.Client(timeout=15) as c:
            while url:
                r = c.get(url, headers={"Authorization": f"Bearer {access_token}"})
                if r.status_code != 200:
                    log.warning("memberOf failed: %s %s", r.status_code, r.text[:200])
                    break
                data = r.json()
                for g in data.get("value", []):
                    names.append(g.get("displayName", ""))
                    names.append(g.get("id", ""))
                url = data.get("@odata.nextLink")
    except Exception as e:  # noqa: BLE001
        log.warning("memberOf error: %s", e)
    return [n for n in names if n]


def complete_login(db: Session, code: str, redirect_uri: str) -> User | None:
    """Exchange the auth code, resolve roles, upsert the user, persist the token cache."""
    cache = msal.SerializableTokenCache()
    app = _msal_app(cache)
    result = app.acquire_token_by_authorization_code(code, scopes=SCOPES, redirect_uri=redirect_uri)
    if "error" in result:
        log.error("Entra token error: %s", result)
        return None
    claims = result.get("id_token_claims", {})
    oid = claims.get("oid")
    email = (claims.get("preferred_username") or claims.get("email") or "").lower()
    name = claims.get("name") or email

    groups = list(claims.get("groups") or [])              # object IDs if group claims are configured
    groups += _fetch_group_names(result["access_token"])    # display names via Graph
    roles = _roles_from_groups(groups)
    if not roles:
        log.warning("User %s signed in but is in no CRM group", email)
        return None

    user = db.query(User).filter((User.entra_oid == oid) | (User.email == email)).first()
    if not user:
        user = User(entra_oid=oid, email=email, display_name=name, roles=roles)
        db.add(user)
    user.entra_oid = oid
    user.email = email
    user.display_name = name
    user.roles = roles
    user.active = True
    user.last_login_at = utcnow()
    if user.has_role("bistro_richmond") and not user.has_role("admin"):
        user.autolog_email = False
        user.graph_refresh_token = None
    else:
        user.graph_refresh_token = _encrypt(cache.serialize())
    db.commit()
    return user


def graph_token_for(db: Session, user: User) -> str | None:
    """Silent access token from the user's stored MSAL cache; refreshes and re-persists as needed."""
    if not user.graph_refresh_token:
        return None
    cache = msal.SerializableTokenCache()
    try:
        cache.deserialize(_decrypt(user.graph_refresh_token))
    except Exception:  # noqa: BLE001
        return None
    app = _msal_app(cache)
    accounts = app.get_accounts()
    if not accounts:
        return None
    result = app.acquire_token_silent(SCOPES, account=accounts[0])
    if not result or "access_token" not in result:
        return None
    if cache.has_state_changed:
        user.graph_refresh_token = _encrypt(cache.serialize())
        db.commit()
    return result["access_token"]


def dev_user(db: Session) -> User:
    user = db.query(User).filter(User.email == settings.dev_user_email).first()
    if not user:
        user = User(email=settings.dev_user_email, display_name=settings.dev_user_name,
                    roles=["admin"], on_pitch_roster=True)
        db.add(user)
        db.commit()
    return user
