from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, Request
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from ..db import get_db
from ..deps import current_user
from ..models import Activity, Contact, Deal, Pipeline, Task, User, utcnow
from ..templating import templates

router = APIRouter()


@router.get("/", name="home")
def home(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    now = utcnow()
    soon = now + timedelta(days=1)
    my_tasks = (db.query(Task).options(joinedload(Task.deal), joinedload(Task.contact))
                .filter(Task.owner_id == user.id, Task.done_at.is_(None), Task.due_at <= soon)
                .order_by(Task.due_at).limit(50).all())
    upcoming = (db.query(Task).options(joinedload(Task.deal), joinedload(Task.contact))
                .filter(Task.owner_id == user.id, Task.done_at.is_(None), Task.due_at > soon)
                .order_by(Task.due_at).limit(10).all())
    pitch_pipes = db.query(Pipeline).filter(Pipeline.kind == "pitch", Pipeline.active.is_(True)).all()
    pitch_cards = (db.query(Deal).options(joinedload(Deal.contact), joinedload(Deal.touchpoint), joinedload(Deal.stage))
                   .filter(Deal.pipeline_id.in_([p.id for p in pitch_pipes]), Deal.closed_at.is_(None),
                           or_(Deal.owner_id == user.id, Deal.owner_id.is_(None)))
                   .order_by(Deal.stage_entered_at).limit(20).all()) if pitch_pipes else []
    stale = (db.query(Deal).options(joinedload(Deal.contact), joinedload(Deal.stage), joinedload(Deal.pipeline))
             .filter(Deal.owner_id == user.id, Deal.closed_at.is_(None),
                     Deal.stage_entered_at < now - timedelta(days=7))
             .order_by(Deal.stage_entered_at).limit(10).all())
    recent = (db.query(Activity).options(joinedload(Activity.contact), joinedload(Activity.user))
              .filter(Activity.kind != "system").order_by(Activity.occurred_at.desc()).limit(15).all())
    return templates.TemplateResponse(request, "home.html", {
        "user": user, "my_tasks": my_tasks, "upcoming": upcoming, "pitch_cards": pitch_cards, "stale": stale,
        "recent": recent, "now": now,
    })


@router.get("/search", name="search")
def search(request: Request, q: str = "", user: User = Depends(current_user), db: Session = Depends(get_db)):
    q = q.strip()
    contacts, deals = [], []
    if q:
        like = f"%{q}%"
        digits = "".join(ch for ch in q if ch.isdigit())
        conds = [Contact.first_name.ilike(like), Contact.last_name.ilike(like), Contact.email.ilike(like),
                 (Contact.first_name + " " + Contact.last_name).ilike(like)]
        if len(digits) >= 4:
            conds.append(Contact.phone.like(f"%{digits}%"))
        contacts = db.query(Contact).filter(or_(*conds)).order_by(Contact.last_name, Contact.first_name).limit(25).all()
        deals = (db.query(Deal).options(joinedload(Deal.contact), joinedload(Deal.stage), joinedload(Deal.pipeline))
                 .filter(Deal.title.ilike(like)).order_by(Deal.opened_at.desc()).limit(15).all())
    tpl = "partials/search_results.html" if request.headers.get("HX-Request") else "search.html"
    return templates.TemplateResponse(request, tpl, {"user": user, "q": q, "contacts": contacts, "deals": deals})
