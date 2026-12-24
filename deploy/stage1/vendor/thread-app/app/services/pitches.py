"""Pitch engine: turns qualifying Touchpoints into Pitch deals and renders outreach templates."""
from __future__ import annotations

import re
from datetime import timedelta

from sqlalchemy.orm import Session

from ..config import settings
from ..models import Contact, Deal, Pitch, Touchpoint, User, utcnow
from .deals import create_deal


def _roster(db: Session) -> list[User]:
    return db.query(User).filter(User.active.is_(True), User.on_pitch_roster.is_(True)).order_by(User.id).all()


def _next_owner(db: Session, pitch: Pitch, roster: list[User]) -> User | None:
    """Round-robin: whoever on the roster has the fewest open deals on this Pitch board."""
    if not roster:
        return None
    counts = {u.id: 0 for u in roster}
    for owner_id, in db.query(Deal.owner_id).filter(Deal.pipeline_id == pitch.pipeline_id, Deal.closed_at.is_(None)):
        if owner_id in counts:
            counts[owner_id] += 1
    return min(roster, key=lambda u: (counts[u.id], u.id))


def run_pitch(db: Session, pitch: Pitch, actor: User | None = None) -> int:
    """Create Pitch deals for every qualifying touchpoint that doesn't already have one. Returns count created."""
    trig = pitch.trigger or {}
    kind = trig.get("touchpoint_kind", "reservation")
    lookahead = int(trig.get("lookahead_days", settings.pitch_lookahead_days))
    now = utcnow()
    q = (db.query(Touchpoint).filter(Touchpoint.kind == kind, Touchpoint.lob == pitch.lob_from,
                                     Touchpoint.occurred_at >= now, Touchpoint.occurred_at <= now + timedelta(days=lookahead)))
    if trig.get("exclude_status"):
        q = q.filter((Touchpoint.status.is_(None)) | (~Touchpoint.status.in_(trig["exclude_status"])))
    existing = {tp_id for tp_id, in db.query(Deal.touchpoint_id).filter(Deal.pipeline_id == pitch.pipeline_id,
                                                                         Deal.touchpoint_id.isnot(None))}
    roster = _roster(db)
    created = 0
    for tp in q.all():
        if tp.id in existing:
            continue
        # one open pitch deal per contact at a time
        if db.query(Deal.id).filter(Deal.pipeline_id == pitch.pipeline_id, Deal.contact_id == tp.contact_id,
                                    Deal.closed_at.is_(None)).first():
            continue
        c: Contact = tp.contact
        title = f"{c.full_name} · {tp.occurred_at.astimezone().strftime('%a %b %-d, %-I:%M %p')}"
        create_deal(db, title=title, pipeline=pitch.pipeline, contact_id=c.id, owner=_next_owner(db, pitch, roster),
                    lob=pitch.lob_to, origin_type="pitch", origin_ref=pitch.key, touchpoint_id=tp.id, actor=actor)
        created += 1
    db.commit()
    return created


def render_template(text: str | None, ctx: dict) -> str:
    """Tiny {{ var }} substitution — no logic, so salespeople can edit templates safely."""
    if not text:
        return ""
    return re.sub(r"{{\s*(\w+)\s*}}", lambda m: str(ctx.get(m.group(1), "")), text)


def template_context(deal: Deal, user: User | None) -> dict:
    c = deal.contact
    tp = deal.touchpoint
    ctx = {
        "first_name": (c.first_name if c else "") or "there",
        "last_name": c.last_name if c else "",
        "full_name": c.full_name if c else "",
        "party_size": tp.party_size if tp and tp.party_size else "",
        "location": (tp.location if tp else "") or "Stock",
        "reservation_date": tp.occurred_at.astimezone().strftime("%A, %B %-d") if tp else "",
        "reservation_time": tp.occurred_at.astimezone().strftime("%-I:%M %p") if tp else "",
        "sender_name": user.display_name if user else "",
        "sender_first_name": (user.display_name.split()[0] if user and user.display_name else ""),
    }
    return ctx
