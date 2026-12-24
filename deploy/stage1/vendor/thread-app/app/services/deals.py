"""Deal lifecycle: stage moves, cadence tasks, fulfillment auto-open, pitch handoff."""
from __future__ import annotations

from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from ..config import settings
from ..models import LOB, Activity, Deal, Pipeline, Stage, Task, User, utcnow


def end_of_today() -> datetime:
    """Entry tasks are due by the end of the local day, not the instant they're created."""
    tz = ZoneInfo(settings.timezone)
    return datetime.combine(datetime.now(tz).date(), time(17, 0), tzinfo=tz)


def due_from_offset(hours: int) -> datetime:
    """Cadence tasks land at 9am local on the target day when the offset is a whole day or more."""
    tz = ZoneInfo(settings.timezone)
    target = datetime.now(tz) + timedelta(hours=hours)
    if hours >= 24:
        target = datetime.combine(target.date(), time(9, 0), tzinfo=tz)
    return target


def log_activity(db: Session, *, kind: str, contact_id: int | None = None, deal_id: int | None = None,
                 user: User | None = None, subject: str | None = None, body: str | None = None,
                 external_ref: str | None = None, external_url: str | None = None) -> Activity:
    a = Activity(kind=kind, contact_id=contact_id, deal_id=deal_id, user_id=user.id if user else None,
                 subject=subject, body=body, external_ref=external_ref, external_url=external_url)
    db.add(a)
    return a


def apply_stage_entry(db: Session, deal: Deal, stage: Stage, user: User | None = None) -> None:
    """Create entry tasks and cadence tasks for a deal entering a stage. Idempotent per stage."""
    now = utcnow()
    for t in stage.entry_tasks or []:
        key = f"entry:{stage.id}:{t['title']}"
        if not db.query(Task.id).filter(Task.deal_id == deal.id, Task.cadence_key == key).first():
            db.add(Task(title=t["title"], body=t.get("body"), deal_id=deal.id, contact_id=deal.contact_id,
                        owner_id=deal.owner_id, due_at=end_of_today(), source="entry", cadence_key=key))
    for c in stage.cadence or []:
        key = f"cadence:{stage.id}:{c['offset_hours']}"
        if not db.query(Task.id).filter(Task.deal_id == deal.id, Task.cadence_key == key).first():
            db.add(Task(title=c["title"], body=c.get("body"), deal_id=deal.id, contact_id=deal.contact_id,
                        owner_id=deal.owner_id, due_at=due_from_offset(int(c["offset_hours"])),
                        source="cadence", cadence_key=key))


def cancel_open_cadence_tasks(db: Session, deal: Deal, old_stage: Stage) -> None:
    """When a deal leaves a stage, its unfinished cadence tasks from that stage are no longer relevant."""
    prefix_c = f"cadence:{old_stage.id}:"
    prefix_e = f"entry:{old_stage.id}:"
    for t in db.query(Task).filter(Task.deal_id == deal.id, Task.done_at.is_(None)).all():
        if t.cadence_key and (t.cadence_key.startswith(prefix_c) or t.cadence_key.startswith(prefix_e)):
            db.delete(t)


def create_deal(db: Session, *, title: str, pipeline: Pipeline, contact_id: int | None, owner: User | None,
                lob: LOB | None = None, origin_type: str | None = None, origin_ref: str | None = None,
                value: float | None = None, parent_deal_id: int | None = None, touchpoint_id: int | None = None,
                account_id: int | None = None, actor: User | None = None, stage: Stage | None = None) -> Deal:
    stage = stage or pipeline.stages[0]
    deal = Deal(title=title, pipeline_id=pipeline.id, stage_id=stage.id, contact_id=contact_id,
                owner_id=owner.id if owner else None, lob=lob or pipeline.lob, origin_type=origin_type,
                origin_ref=origin_ref, value=value, parent_deal_id=parent_deal_id, touchpoint_id=touchpoint_id,
                account_id=account_id)
    db.add(deal)
    db.flush()
    apply_stage_entry(db, deal, stage, actor)
    log_activity(db, kind="system", contact_id=contact_id, deal_id=deal.id, user=actor,
                 subject=f"Deal opened in {pipeline.name} · {stage.name}")
    return deal


def move_deal(db: Session, deal: Deal, new_stage: Stage, actor: User | None, lost_reason: str | None = None) -> None:
    old = deal.stage
    if old.id == new_stage.id:
        return
    cancel_open_cadence_tasks(db, deal, old)
    deal.stage_id = new_stage.id
    deal.stage = new_stage
    deal.stage_entered_at = utcnow()
    if new_stage.is_won or new_stage.is_lost:
        deal.closed_at = utcnow()
        deal.outcome = "won" if new_stage.is_won else "lost"
        deal.lost_reason = lost_reason if new_stage.is_lost else None
    else:
        deal.closed_at = None
        deal.outcome = None
    apply_stage_entry(db, deal, new_stage, actor)
    log_activity(db, kind="stage_change", contact_id=deal.contact_id, deal_id=deal.id, user=actor,
                 subject=f"{old.name} → {new_stage.name}", body=lost_reason)

    # Retail sale reaching Ordered opens an Order Fulfillment deal (Release B board; harmless if absent)
    if deal.pipeline.key == "retail_sale" and new_stage.key == "ordered":
        ful = db.query(Pipeline).filter(Pipeline.key == "order_fulfillment", Pipeline.active.is_(True)).first()
        if ful and not any(c.pipeline_id == ful.id for c in deal.children):
            create_deal(db, title=deal.title, pipeline=ful, contact_id=deal.contact_id, owner=deal.owner,
                        lob=deal.lob, origin_type="deal", origin_ref=str(deal.id), value=deal.value,
                        parent_deal_id=deal.id, account_id=deal.account_id, actor=actor)


def handoff_from_pitch(db: Session, pitch_deal: Deal, target: Pipeline, actor: User) -> Deal:
    """A converted Pitch spawns a real sales deal, linked back to the pitch deal."""
    title = pitch_deal.contact.full_name if pitch_deal.contact else pitch_deal.title
    new = create_deal(db, title=title, pipeline=target, contact_id=pitch_deal.contact_id, owner=actor,
                      lob=target.lob, origin_type="pitch", origin_ref=pitch_deal.pipeline.key,
                      parent_deal_id=pitch_deal.id, account_id=pitch_deal.account_id, actor=actor)
    log_activity(db, kind="system", contact_id=pitch_deal.contact_id, deal_id=pitch_deal.id, user=actor,
                 subject=f"Handed off to {target.name} (deal #{new.id})")
    return new
