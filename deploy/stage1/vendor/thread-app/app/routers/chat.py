"""Txtur CRM Action Panel — a Chatwoot Dashboard App.

Chatwoot renders /chat/panel in an iframe beside every conversation and posts the conversation, contact and
agent to it. The panel shows who the chatter is in CRM terms and lets the agent act (task, deal, flag, note)
without leaving Chatwoot. Register it in Chatwoot: Settings → Integrations → Dashboard Apps →
URL https://txturtools.com/crm/chat/panel .
"""
from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import HTMLResponse
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..deps import LoginRequired, current_user
from ..models import Activity, Contact, Task, Touchpoint, User, utcnow
from ..services import chat
from ..services.contacts import find_contact
from ..services.deals import create_deal, end_of_today, log_activity
from ..templating import templates

router = APIRouter(prefix="/chat")
cw = chat.Chatwoot()


@router.get("/panel", name="chat_panel")
def panel(request: Request, db: Session = Depends(get_db)):
    """The iframe shell. Signed-out agents get a sign-in link that opens in a new tab (Entra won't load in a frame)."""
    try:
        user = current_user(request, db)
    except LoginRequired:
        login = str(request.url_for("login"))
        return templates.TemplateResponse(request, "chat_panel.html", {"user": None, "login_url": login})
    return templates.TemplateResponse(request, "chat_panel.html", {"user": user, "login_url": None})


def _load(db: Session, *, conv_id: str, cw_contact_id: str | None, email: str | None, phone: str | None):
    contact = chat.contact_by_chatwoot_id(db, cw_contact_id)
    if contact is None and (email or phone):
        contact = find_contact(db, email, phone)
    act = db.query(Activity).filter(Activity.external_ref == f"chatwoot:{conv_id}").first() if conv_id else None
    if contact is None and act is not None:
        contact = act.contact
    task = db.query(Task).filter(Task.cadence_key == f"chat:{conv_id}").first() if conv_id else None
    return contact, act, task


def _ctx(request: Request, db: Session, user: User, conv_id: str, cw_contact_id: str | None, email: str | None,
         phone: str | None, referer: str | None, flash: str | None = None) -> dict:
    contact, act, task = _load(db, conv_id=conv_id, cw_contact_id=cw_contact_id, email=email, phone=phone)
    page = chat.classify_page(referer or ((act.meta or {}).get("page") if act else None))
    users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
    open_deals = [d for d in (contact.deals if contact else []) if d.is_open]
    recent = []
    if contact:
        recent = [a for a in contact.activities if a.external_ref != f"chatwoot:{conv_id}"][:5]
    trade_owner = chat.user_by_email(db, settings.chat_trade_owner_email)
    return {"user": user, "contact": contact, "act": act, "task": task, "page": page, "users": users,
            "open_deals": open_deals, "recent": recent, "conv_id": conv_id, "cw_contact_id": cw_contact_id or "",
            "email": email or "", "phone": phone or "", "referer": referer or "", "flash": flash,
            "is_placeholder": chat.is_placeholder(contact), "trade_owner": trade_owner,
            "retail": chat.retail_sale_pipeline(db), "labels": chat.CHAT_LABELS}


@router.get("/panel/body", name="chat_panel_body")
def panel_body(request: Request, conv_id: str = "", cw_contact_id: str = "", email: str = "", phone: str = "",
               referer: str = "", user: User = Depends(current_user), db: Session = Depends(get_db)):
    return templates.TemplateResponse(request, "partials/chat_panel_body.html",
                                      _ctx(request, db, user, conv_id, cw_contact_id, email, phone, referer))


def _require_contact(db: Session, conv_id: str, cw_contact_id: str, email: str, phone: str) -> tuple[Contact, Activity | None]:
    contact, act, _ = _load(db, conv_id=conv_id, cw_contact_id=cw_contact_id or None, email=email or None, phone=phone or None)
    if contact is None:
        raise HTTPException(409, "This chat hasn't reached the CRM yet — wait a moment and try again.")
    return contact, act


@router.post("/panel/task", name="chat_panel_task")
def panel_task(request: Request, conv_id: str = Form(""), cw_contact_id: str = Form(""), email: str = Form(""),
               phone: str = Form(""), referer: str = Form(""), title: str = Form(""), owner_id: str = Form(""),
               due: str = Form("today"), label: str = Form(""),
               user: User = Depends(current_user), db: Session = Depends(get_db)):
    contact, act = _require_contact(db, conv_id, cw_contact_id, email, phone)
    page = chat.classify_page(referer or ((act.meta or {}).get("page") if act else None))
    labels = [label] if label in chat.CHAT_LABELS else []
    owner = db.get(User, int(owner_id)) if owner_id.isdigit() else None
    if owner is None and owner_id == "roster":
        owner = chat.pick_owner(db, labels=labels or ["lead"])
    if owner is None and owner_id == "trade":
        owner = chat.pick_owner(db, labels=["trade"])
    if owner is None:
        owner = user
    tz = ZoneInfo(settings.timezone)
    due_at = end_of_today()
    if due == "tomorrow":
        due_at = due_at + timedelta(days=1)
    elif due == "3d":
        due_at = due_at + timedelta(days=3)
    elif due == "week":
        due_at = due_at + timedelta(days=7)
    title = title.strip() or (chat.LABEL_TITLES.get(label, "Follow up web chat") + f": {contact.full_name}")
    body = f"Chatted from {page['label']}." + (f"\n{page['url']}" if page.get("url") else "")
    if act and act.body:
        body += "\n\n" + act.body[:3000]
    t = chat.chat_task(db, contact=contact, conv_id=conv_id or f"manual-{utcnow().timestamp()}", title=title,
                       body=body, owner=owner, due_at=due_at)
    flash = None
    if t is None:
        flash = "A follow-up task already exists for this chat."
    else:
        if labels:
            chat.add_tags(contact, chat.LABEL_TAGS[labels[0]])
            cw.add_labels(conv_id, labels)
        log_activity(db, kind="system", contact_id=contact.id, user=user,
                     subject=f"Chat follow-up task for {owner.display_name if owner else 'unassigned'}")
        flash = f"Task created for {owner.display_name if owner else 'unassigned'} · due {t.due_at.astimezone(tz).strftime('%a %b %-d')}"
    contact.last_touch_at = utcnow()
    db.commit()
    return templates.TemplateResponse(request, "partials/chat_panel_body.html",
                                      _ctx(request, db, user, conv_id, cw_contact_id, email, phone, referer, flash))


@router.post("/panel/deal", name="chat_panel_deal")
def panel_deal(request: Request, conv_id: str = Form(""), cw_contact_id: str = Form(""), email: str = Form(""),
               phone: str = Form(""), referer: str = Form(""), owner_id: str = Form(""),
               user: User = Depends(current_user), db: Session = Depends(get_db)):
    contact, act = _require_contact(db, conv_id, cw_contact_id, email, phone)
    if chat.is_placeholder(contact):
        raise HTTPException(409, "Ask the visitor for an email or phone first — a deal needs a real contact.")
    pipeline = chat.retail_sale_pipeline(db)
    if pipeline is None:
        raise HTTPException(500, "Retail Sale pipeline is missing.")
    existing = next((d for d in contact.deals if d.is_open and d.pipeline_id == pipeline.id), None)
    if existing:
        flash = f"Already has an open Retail Sale deal ({existing.stage.name})."
    else:
        owner = db.get(User, int(owner_id)) if owner_id.isdigit() else user
        page = chat.classify_page(referer or ((act.meta or {}).get("page") if act else None))
        tp = db.query(Touchpoint).filter(Touchpoint.system == "chatwoot", Touchpoint.external_id == conv_id).first()
        deal = create_deal(db, title=contact.full_name, pipeline=pipeline, contact_id=contact.id, owner=owner,
                           lob=pipeline.lob, origin_type="lead_source", origin_ref="web chat",
                           touchpoint_id=tp.id if tp else None, account_id=contact.account_id, actor=user)
        if page.get("detail"):
            deal.notes = f"Chatted from {page['label']}"
        if act:
            act.deal_id = deal.id
        cw.add_labels(conv_id, ["lead"])
        flash = f"Retail Sale deal opened at {pipeline.stages[0].name} for {owner.display_name}."
    db.commit()
    return templates.TemplateResponse(request, "partials/chat_panel_body.html",
                                      _ctx(request, db, user, conv_id, cw_contact_id, email, phone, referer, flash))


@router.post("/panel/flag", name="chat_panel_flag")
def panel_flag(request: Request, conv_id: str = Form(""), cw_contact_id: str = Form(""), email: str = Form(""),
               phone: str = Form(""), referer: str = Form(""), label: str = Form(""),
               user: User = Depends(current_user), db: Session = Depends(get_db)):
    if label not in chat.CHAT_LABELS:
        raise HTTPException(422)
    contact, act = _require_contact(db, conv_id, cw_contact_id, email, phone)
    chat.add_tags(contact, chat.LABEL_TAGS[label])
    if act:
        act.meta = {**(act.meta or {}), "labels": sorted(set((act.meta or {}).get("labels") or []) | {label})}
    cw.add_labels(conv_id, [label])
    db.commit()
    return templates.TemplateResponse(request, "partials/chat_panel_body.html",
                                      _ctx(request, db, user, conv_id, cw_contact_id, email, phone, referer,
                                           f"Flagged {label}."))


@router.post("/panel/note", name="chat_panel_note")
def panel_note(request: Request, conv_id: str = Form(""), cw_contact_id: str = Form(""), email: str = Form(""),
               phone: str = Form(""), referer: str = Form(""), body: str = Form(""),
               user: User = Depends(current_user), db: Session = Depends(get_db)):
    contact, act = _require_contact(db, conv_id, cw_contact_id, email, phone)
    body = body.strip()
    if not body:
        raise HTTPException(422)
    log_activity(db, kind="note", contact_id=contact.id, user=user, subject="Note from web chat", body=body)
    contact.last_touch_at = utcnow()
    db.commit()
    return templates.TemplateResponse(request, "partials/chat_panel_body.html",
                                      _ctx(request, db, user, conv_id, cw_contact_id, email, phone, referer, "Note saved."))


@router.post("/panel/identify", name="chat_panel_identify")
def panel_identify(request: Request, conv_id: str = Form(""), cw_contact_id: str = Form(""), referer: str = Form(""),
                   first_name: str = Form(""), last_name: str = Form(""), email: str = Form(""), phone: str = Form(""),
                   user: User = Depends(current_user), db: Session = Depends(get_db)):
    """The agent learned who the visitor is in conversation — give the placeholder a name/email/phone."""
    if not (email.strip() or phone.strip()):
        raise HTTPException(422, "Email or phone is needed.")
    contact, how = chat.identify_contact(db, cw_id=cw_contact_id or None, email=email, phone=phone,
                                         name=f"{first_name} {last_name}".strip(), conv_id=conv_id, source="Web chat (Txtur)")
    if first_name.strip():
        contact.first_name, contact.last_name = first_name.strip(), last_name.strip()
    if conv_id:
        act = db.query(Activity).filter(Activity.external_ref == f"chatwoot:{conv_id}").first()
        if act and act.contact_id != contact.id:
            act.contact_id = contact.id
        tag = chat.classify_page(referer or ((act.meta or {}).get("page") if act else None))["tag"]
        chat.add_tags(contact, tag)
    db.commit()
    return templates.TemplateResponse(request, "partials/chat_panel_body.html",
                                      _ctx(request, db, user, conv_id, contact.chatwoot_contact_id or cw_contact_id,
                                           contact.email or "", contact.phone or "", referer,
                                           "Matched to an existing contact." if how in ("matched", "merged") else "Contact saved."))
