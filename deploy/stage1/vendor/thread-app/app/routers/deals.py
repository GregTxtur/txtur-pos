from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..deps import current_user, require_role
from ..models import Deal, Pipeline, Pitch, Stage, Task, User, utcnow
from ..services import graph
from ..services.deals import handoff_from_pitch, log_activity, move_deal
from ..services.pitches import render_template, template_context
from ..templating import templates

router = APIRouter(prefix="/deals")


def _get(db: Session, deal_id: int) -> Deal:
    d = db.get(Deal, deal_id)
    if not d:
        raise HTTPException(404)
    return d


@router.get("/{deal_id}", name="deal")
def deal_detail(request: Request, deal_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    d = _get(db, deal_id)
    users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
    pitch = db.query(Pitch).filter(Pitch.pipeline_id == d.pipeline_id).first() if d.pipeline.kind == "pitch" else None
    open_tasks = [t for t in d.tasks if not t.done_at]
    done_tasks = [t for t in d.tasks if t.done_at]
    return templates.TemplateResponse(request, "deal.html", {
        "user": user, "d": d, "users": users, "pitch": pitch, "open_tasks": open_tasks, "done_tasks": done_tasks,
        "graph_ok": bool(user.graph_refresh_token) or settings.dev_auth_bypass,
    })


@router.post("/{deal_id}", name="deal_update")
def deal_update(request: Request, deal_id: int, title: str = Form(""), value: str = Form(""),
                owner_id: int | None = Form(None), notes: str = Form(""), shopify_draft_order_id: str = Form(""),
                user: User = Depends(require_role("sales", "ops")), db: Session = Depends(get_db)):
    d = _get(db, deal_id)
    d.title = title.strip() or d.title
    v = value.replace("$", "").replace(",", "").strip()
    d.value = float(v) if v else None
    d.owner_id = owner_id or None
    d.notes = notes or None
    d.shopify_draft_order_id = shopify_draft_order_id.strip() or None
    db.commit()
    return RedirectResponse(request.url_for("deal", deal_id=d.id), status_code=303)


@router.post("/{deal_id}/stage", name="deal_stage")
def deal_stage(request: Request, deal_id: int, stage_id: int = Form(...), lost_reason: str = Form(""),
               user: User = Depends(require_role("sales", "ops")), db: Session = Depends(get_db)):
    d = _get(db, deal_id)
    s = db.get(Stage, stage_id)
    if not s or s.pipeline_id != d.pipeline_id:
        raise HTTPException(400)
    move_deal(db, d, s, user, lost_reason=lost_reason or None)
    db.commit()
    return RedirectResponse(request.url_for("deal", deal_id=d.id), status_code=303)


@router.post("/{deal_id}/task", name="deal_task")
def deal_add_task(request: Request, deal_id: int, title: str = Form(...), due: str = Form(""),
                  user: User = Depends(require_role("sales", "ops")), db: Session = Depends(get_db)):
    d = _get(db, deal_id)
    due_at = None
    if due:
        due_at = datetime.fromisoformat(due).replace(tzinfo=ZoneInfo(settings.timezone))
    t = Task(title=title.strip(), deal_id=d.id, contact_id=d.contact_id, owner_id=d.owner_id or user.id,
             due_at=due_at or utcnow(), source="manual")
    db.add(t)
    db.commit()
    return RedirectResponse(request.url_for("deal", deal_id=d.id), status_code=303)


@router.post("/{deal_id}/handoff", name="deal_handoff")
def deal_handoff(request: Request, deal_id: int, user: User = Depends(require_role("sales")), db: Session = Depends(get_db)):
    d = _get(db, deal_id)
    pitch = db.query(Pitch).filter(Pitch.pipeline_id == d.pipeline_id).first()
    target = pitch.handoff_pipeline if pitch and pitch.handoff_pipeline else \
        db.query(Pipeline).filter(Pipeline.key == "retail_sale").first()
    if not target:
        raise HTTPException(400, "No hand-off pipeline configured")
    new = handoff_from_pitch(db, d, target, user)
    won = next((s for s in d.pipeline.stages if s.is_won), None)
    if won:
        move_deal(db, d, won, user)
    db.commit()
    return RedirectResponse(request.url_for("deal", deal_id=new.id), status_code=303)


# ---- Outreach: compose and create an Outlook draft ----

@router.get("/{deal_id}/compose", name="deal_compose")
def deal_compose(request: Request, deal_id: int, user: User = Depends(require_role("sales")), db: Session = Depends(get_db)):
    d = _get(db, deal_id)
    pitch = db.query(Pitch).filter(Pitch.pipeline_id == d.pipeline_id).first()
    ctx = template_context(d, user)
    subject = render_template(pitch.message_subject if pitch else "", ctx) or f"From {ctx['sender_first_name']} at Txtur"
    body = render_template(pitch.message_template if pitch else "", ctx)
    to = (d.contact.email if d.contact else "") or ""
    return templates.TemplateResponse(request, "partials/compose.html", {
        "user": user, "d": d, "subject": subject, "body": body, "to": to,
        "no_email": not to, "no_consent": bool(d.contact and d.contact.email_consent is False)})


@router.post("/{deal_id}/compose", name="deal_compose_send")
def deal_compose_send(request: Request, deal_id: int, to: str = Form(""), subject: str = Form(""), body: str = Form(""),
                      user: User = Depends(require_role("sales")), db: Session = Depends(get_db)):
    d = _get(db, deal_id)
    if not to.strip():
        raise HTTPException(400, "No email address for this contact.")
    try:
        msg = graph.create_draft(db, user, to=[to.strip()], subject=subject.strip(), body_text=body)
    except graph.GraphUnavailable as e:
        return templates.TemplateResponse(request, "partials/flash.html", {"msg": str(e), "error": True})
    a = log_activity(db, kind="email", contact_id=d.contact_id, deal_id=d.id, user=user,
                     subject=f"Draft created: {subject.strip()}", body=body, external_ref=msg.get("id"),
                     external_url=msg.get("webLink"))
    # Invitation written → move Upcoming → Invited on pitch boards
    if d.pipeline.kind == "pitch" and d.stage.key == "upcoming":
        nxt = next((s for s in d.pipeline.stages if s.key == "invited"), None)
        if nxt:
            move_deal(db, d, nxt, user)
    for t in d.tasks:
        if not t.done_at and t.source == "entry" and "invitation" in t.title.lower():
            t.done_at = utcnow()
    db.commit()
    return templates.TemplateResponse(request, "partials/flash.html", {
        "msg": "Draft is in your Outlook — open it, read it over, and send.", "link": msg.get("webLink"),
        "refresh": True})


# ---- Calendar ----

@router.post("/{deal_id}/event", name="deal_event")
def deal_event(request: Request, deal_id: int, subject: str = Form(...), start: str = Form(...), minutes: int = Form(60),
               location: str = Form(""), invite_contact: bool = Form(False), body: str = Form(""),
               user: User = Depends(require_role("sales", "ops")), db: Session = Depends(get_db)):
    d = _get(db, deal_id)
    st = datetime.fromisoformat(start)
    en = st + timedelta(minutes=minutes)
    attendees = [d.contact.email] if invite_contact and d.contact and d.contact.email else []
    try:
        ev = graph.create_event(db, user, subject=subject, start_iso=st.isoformat(), end_iso=en.isoformat(),
                                tz=settings.timezone, body=body, attendees=attendees, location=location)
    except graph.GraphUnavailable as e:
        return templates.TemplateResponse(request, "partials/flash.html", {"msg": str(e), "error": True})
    a = log_activity(db, kind="meeting", contact_id=d.contact_id, deal_id=d.id, user=user,
                     subject=f"Scheduled: {subject}", body=f"{st.strftime('%a %b %-d, %-I:%M %p')} · {location}".strip(" ·"),
                     external_ref=ev.get("id"), external_url=ev.get("webLink"))
    a.occurred_at = st.replace(tzinfo=ZoneInfo(settings.timezone))
    db.commit()
    return templates.TemplateResponse(request, "partials/flash.html", {"msg": "Added to your Outlook calendar.",
                                                                       "link": ev.get("webLink"), "refresh": True})
