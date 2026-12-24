from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlalchemy.orm import Session, joinedload

from ..config import settings
from ..db import get_db
from ..deps import current_user, require_role
from ..models import Task, User, utcnow
from ..templating import templates

router = APIRouter(prefix="/tasks")


@router.get("", name="tasks")
def list_tasks(request: Request, who: str = "me", when: str = "open", user: User = Depends(current_user),
               db: Session = Depends(get_db)):
    q = db.query(Task).options(joinedload(Task.deal), joinedload(Task.contact), joinedload(Task.owner))
    if who == "me":
        q = q.filter(Task.owner_id == user.id)
    elif who.isdigit():
        q = q.filter(Task.owner_id == int(who))
    if when == "open":
        q = q.filter(Task.done_at.is_(None)).order_by(Task.due_at)
    elif when == "done":
        q = q.filter(Task.done_at.isnot(None)).order_by(Task.done_at.desc())
    rows = q.limit(200).all()
    users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
    return templates.TemplateResponse(request, "tasks.html", {"user": user, "tasks": rows, "who": who, "when": when,
                                                              "users": users, "now": utcnow()})


@router.post("/{task_id}/done", name="task_done")
def task_done(request: Request, task_id: int, undo: bool = Form(False),
              user: User = Depends(require_role("sales", "ops", "marketing")), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t:
        raise HTTPException(404)
    t.done_at = None if undo else utcnow()
    db.commit()
    db.refresh(t)
    return templates.TemplateResponse(request, "partials/task_row.html", {"user": user, "t": t, "now": utcnow()})


@router.post("/{task_id}/snooze", name="task_snooze")
def task_snooze(request: Request, task_id: int, days: int = Form(1),
                user: User = Depends(require_role("sales", "ops", "marketing")), db: Session = Depends(get_db)):
    t = db.get(Task, task_id)
    if not t:
        raise HTTPException(404)
    base = max(t.due_at or utcnow(), utcnow())
    t.due_at = base + timedelta(days=days)
    db.commit()
    db.refresh(t)
    return templates.TemplateResponse(request, "partials/task_row.html", {"user": user, "t": t, "now": utcnow()})


@router.post("/new", name="task_new")
def task_new(request: Request, title: str = Form(...), due: str = Form(""), contact_id: int | None = Form(None),
             deal_id: int | None = Form(None), user: User = Depends(require_role("sales", "ops", "marketing")),
             db: Session = Depends(get_db)):
    due_at = datetime.fromisoformat(due).replace(tzinfo=ZoneInfo(settings.timezone)) if due else utcnow()
    t = Task(title=title.strip(), due_at=due_at, owner_id=user.id, contact_id=contact_id, deal_id=deal_id, source="manual")
    db.add(t)
    db.commit()
    if request.headers.get("HX-Request"):
        db.refresh(t)
        return templates.TemplateResponse(request, "partials/task_row.html", {"user": user, "t": t, "now": utcnow()})
    return RedirectResponse(request.headers.get("referer") or request.url_for("tasks"), status_code=303)
