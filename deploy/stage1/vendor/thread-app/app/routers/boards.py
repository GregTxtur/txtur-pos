from __future__ import annotations

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session, joinedload

from ..db import get_db
from ..deps import current_user, require_role
from ..models import Deal, Pipeline, Stage, User
from ..services.deals import move_deal
from ..templating import templates

router = APIRouter(prefix="/boards")


def _pipelines(db: Session) -> list[Pipeline]:
    return db.query(Pipeline).filter(Pipeline.active.is_(True)).order_by(Pipeline.sort_order).all()


@router.get("", name="boards")
def boards_index(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)):
    pipes = _pipelines(db)
    if not pipes:
        raise HTTPException(404)
    return RedirectResponse(request.url_for("board", key=pipes[0].key), status_code=302)


@router.get("/{key}", name="board")
def board(request: Request, key: str, owner: str = "", show_closed: bool = False,
          user: User = Depends(current_user), db: Session = Depends(get_db)):
    pipes = _pipelines(db)
    pipe = next((p for p in pipes if p.key == key), None)
    if not pipe:
        raise HTTPException(404)
    q = (db.query(Deal).options(joinedload(Deal.contact), joinedload(Deal.owner), joinedload(Deal.touchpoint), joinedload(Deal.account))
         .filter(Deal.pipeline_id == pipe.id))
    if owner == "me":
        q = q.filter(Deal.owner_id == user.id)
    elif owner.isdigit():
        q = q.filter(Deal.owner_id == int(owner))
    deals = q.order_by(Deal.sort_index, Deal.stage_entered_at.desc()).all()
    if pipe.kind == "pitch":
        deals.sort(key=lambda d: (d.touchpoint.occurred_at if d.touchpoint else d.opened_at))
    by_stage: dict[int, list[Deal]] = {s.id: [] for s in pipe.stages}
    for d in deals:
        if d.closed_at and not show_closed and d.days_in_stage > 14:
            continue
        by_stage.setdefault(d.stage_id, []).append(d)
    open_task_counts = {}
    from ..models import Task
    for deal_id, n in db.query(Task.deal_id, __import__("sqlalchemy").func.count(Task.id)).filter(
            Task.deal_id.in_([d.id for d in deals] or [0]), Task.done_at.is_(None)).group_by(Task.deal_id):
        open_task_counts[deal_id] = n
    users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
    return templates.TemplateResponse(request, "board.html", {
        "user": user, "pipelines": pipes, "pipe": pipe, "by_stage": by_stage, "owner": owner, "users": users,
        "show_closed": show_closed, "open_task_counts": open_task_counts,
    })


@router.post("/{key}/move", name="board_move")
def board_move(request: Request, key: str, deal_id: int = Form(...), stage_id: int = Form(...),
               lost_reason: str = Form(""), user: User = Depends(require_role("sales", "ops")),
               db: Session = Depends(get_db)):
    deal = db.get(Deal, deal_id)
    stage = db.get(Stage, stage_id)
    if not deal or not stage or stage.pipeline_id != deal.pipeline_id or deal.pipeline.key != key:
        raise HTTPException(400, "Bad move")
    move_deal(db, deal, stage, user, lost_reason=lost_reason or None)
    db.commit()
    db.refresh(deal)
    from ..models import Task
    n = db.query(Task).filter(Task.deal_id == deal.id, Task.done_at.is_(None)).count()
    return templates.TemplateResponse(request, "partials/deal_card.html", {"user": user, "d": deal, "pipe": deal.pipeline,
                                                                           "open_task_counts": {deal.id: n}})
