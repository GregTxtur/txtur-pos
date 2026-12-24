from __future__ import annotations

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import current_user, require_role
from ..models import Pitch, User
from ..services.importers import upcoming_reservations
from ..services.pitches import run_pitch
from ..templating import templates

router = APIRouter(prefix="/pitches")


@router.get("", name="pitches")
def pitches_home(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    pitches = db.query(Pitch).order_by(Pitch.id).all()
    upcoming = upcoming_reservations(db)
    return templates.TemplateResponse(request, "pitches.html", {"user": user, "pitches": pitches, "upcoming": upcoming})


@router.post("/{pitch_id}/run", name="pitch_run")
def pitch_run(request: Request, pitch_id: int, user: User = Depends(require_role("sales", "marketing")),
              db: Session = Depends(get_db)):
    p = db.get(Pitch, pitch_id)
    if not p:
        raise HTTPException(404)
    n = run_pitch(db, p, user)
    return RedirectResponse(request.url_for("board", key=p.pipeline.key).include_query_params(created=n), status_code=303)


@router.post("/{pitch_id}", name="pitch_update")
def pitch_update(request: Request, pitch_id: int, message_subject: str = Form(""), message_template: str = Form(""),
                 lookahead_days: int = Form(7), active: bool = Form(False),
                 user: User = Depends(require_role("admin", "marketing")), db: Session = Depends(get_db)):
    p = db.get(Pitch, pitch_id)
    if not p:
        raise HTTPException(404)
    p.message_subject = message_subject.strip() or None
    p.message_template = message_template
    p.trigger = {**(p.trigger or {}), "lookahead_days": max(1, min(60, lookahead_days))}
    p.active = active
    db.commit()
    return RedirectResponse(request.url_for("pitches"), status_code=303)
