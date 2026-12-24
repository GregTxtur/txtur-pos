from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import require_role
from ..config import settings
from ..models import LOB, IntegrationState, Offer, Pipeline, Stage, User
from ..services.orders_sync import shopify_configured
from ..services import files as filestore
from ..services.autolog import STATE_KEY as AUTOLOG_KEY, user_states
from ..templating import templates

router = APIRouter(prefix="/admin", dependencies=[Depends(require_role("admin"))])


@router.get("", name="admin")
def admin_home(request: Request, user: User = Depends(require_role("admin")), db: Session = Depends(get_db)):
    pipes = db.query(Pipeline).order_by(Pipeline.sort_order).all()
    users = db.query(User).order_by(User.display_name).all()
    offers = db.query(Offer).order_by(Offer.name).all()
    states = {s.key: s for s in db.query(IntegrationState).all()}
    integrations = [
        {"key": "airtable_orders", "name": "Airtable — Active Orders (furniture)", "configured": bool(settings.airtable_token),
         "hint": "AIRTABLE_TOKEN in .env", "state": states.get("airtable_orders")},
        {"key": "shopify_orders", "name": "Shopify — Orders", "configured": shopify_configured(),
         "hint": "SHOPIFY_SHOP + SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET in .env", "state": states.get("shopify_orders")},
        {"key": AUTOLOG_KEY, "name": "Outlook — email auto-logging", "configured": settings.autolog_enabled,
         "hint": "AUTOLOG_ENABLED=true in .env", "state": states.get(AUTOLOG_KEY), "no_full": True},
        {"key": "db_backup", "name": "Files & backups — " + (f"bucket {settings.s3_bucket}" if filestore.configured() else "bucket"),
         "configured": filestore.configured(), "hint": "S3_BUCKET (+ grant the instance access to it) in .env",
         "state": states.get("db_backup"), "no_full": True, "label": "Back up now"},
    ]
    autolog_state = states.get(AUTOLOG_KEY)
    blocklist = "\n".join(((autolog_state.stats if autolog_state else {}) or {}).get("blocklist") or [])
    return templates.TemplateResponse(request, "admin.html", {"user": user, "pipelines": pipes, "users": users,
                                                              "offers": offers, "integrations": integrations,
                                                              "autolog_states": user_states(db), "blocklist": blocklist,
                                                              "settings_internal": settings.autolog_internal_domains,
                                                              "settings_skip": settings.autolog_skip_folders})


@router.post("/sync/{key}", name="admin_sync")
def admin_sync(request: Request, key: str, full: bool = Form(False), db: Session = Depends(get_db)):
    from ..services.orders_sync import sync_airtable, sync_shopify
    try:
        if key == "airtable_orders":
            stats = sync_airtable(db, full=full)
        elif key == "shopify_orders":
            stats = sync_shopify(db, full=full)
        elif key == AUTOLOG_KEY:
            from ..services.autolog import sync_all
            stats = sync_all(db)
        elif key == "db_backup":
            from ..services.backup import run_backup
            stats = run_backup(db)
        else:
            raise HTTPException(404)
        msg = "Synced: " + ", ".join(f"{k} {v}" for k, v in stats.items())
    except Exception as e:  # noqa: BLE001
        msg = f"Sync failed: {e}"
    return RedirectResponse(request.url_for("admin").include_query_params(msg=msg), status_code=303)


@router.post("/users/{user_id}", name="admin_user")
def admin_user(request: Request, user_id: int, active: bool = Form(False), on_pitch_roster: bool = Form(False),
               autolog_email: bool = Form(False),
               lobs: list[str] = Form([]), db: Session = Depends(get_db)):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404)
    u.active = active
    u.on_pitch_roster = on_pitch_roster
    u.autolog_email = autolog_email
    u.lobs = [l for l in lobs if l in LOB.__members__]
    db.commit()
    return RedirectResponse(request.url_for("admin"), status_code=303)


@router.get("/stages/{stage_id}", name="admin_stage")
def admin_stage(request: Request, stage_id: int, user: User = Depends(require_role("admin")), db: Session = Depends(get_db)):
    s = db.get(Stage, stage_id)
    if not s:
        raise HTTPException(404)
    return templates.TemplateResponse(request, "admin_stage.html", {
        "user": user, "s": s, "cadence_json": json.dumps(s.cadence or [], indent=2),
        "entry_json": json.dumps(s.entry_tasks or [], indent=2)})


@router.post("/stages/{stage_id}", name="admin_stage_save")
def admin_stage_save(request: Request, stage_id: int, name: str = Form(...), cadence: str = Form("[]"),
                     entry_tasks: str = Form("[]"), db: Session = Depends(get_db)):
    s = db.get(Stage, stage_id)
    if not s:
        raise HTTPException(404)
    try:
        c = json.loads(cadence or "[]")
        e = json.loads(entry_tasks or "[]")
        assert isinstance(c, list) and isinstance(e, list)
        for item in c:
            int(item["offset_hours"]); str(item["title"])
        for item in e:
            str(item["title"])
    except Exception as ex:  # noqa: BLE001
        raise HTTPException(400, f"Cadence / entry tasks must be valid JSON lists: {ex}")
    s.name = name.strip()
    s.cadence, s.entry_tasks = c, e
    db.commit()
    return RedirectResponse(request.url_for("admin"), status_code=303)


@router.post("/offers", name="admin_offer_new")
def admin_offer_new(request: Request, name: str = Form(...), description: str = Form(""), terms: str = Form(""),
                    lob: str = Form(""), db: Session = Depends(get_db)):
    key = "".join(ch if ch.isalnum() else "_" for ch in name.lower())[:50]
    if db.query(Offer).filter(Offer.key == key).first():
        key = f"{key}_{db.query(Offer).count() + 1}"
    db.add(Offer(key=key, name=name.strip(), description=description or None, terms=terms or None,
                 lob=LOB(lob) if lob else None))
    db.commit()
    return RedirectResponse(request.url_for("admin"), status_code=303)


@router.post("/offers/{offer_id}/toggle", name="admin_offer_toggle")
def admin_offer_toggle(request: Request, offer_id: int, db: Session = Depends(get_db)):
    o = db.get(Offer, offer_id)
    if o:
        o.active = not o.active
        db.commit()
    return RedirectResponse(request.url_for("admin"), status_code=303)


@router.post("/autolog/blocklist", name="admin_autolog_blocklist")
def admin_autolog_blocklist(request: Request, blocklist: str = Form(""), db: Session = Depends(get_db)):
    st = db.get(IntegrationState, AUTOLOG_KEY) or IntegrationState(key=AUTOLOG_KEY, stats={})
    db.add(st)
    addrs = sorted({a.strip().lower() for a in blocklist.replace(",", "\n").splitlines() if a.strip()})
    st.stats = {**(st.stats or {}), "blocklist": addrs}
    db.commit()
    return RedirectResponse(request.url_for("admin").include_query_params(msg=f"Blocklist saved ({len(addrs)} addresses)."), status_code=303)
