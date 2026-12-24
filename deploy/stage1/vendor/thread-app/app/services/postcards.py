"""Fictional mailpieces, visits and showroom routing for the postcard preview."""
from __future__ import annotations

import hashlib
import hmac
import re
from datetime import datetime, timedelta
from secrets import token_hex
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select, text
from sqlalchemy.orm import Session

from ..config import settings
from ..models import Contact, Deal, LOB, Pipeline, Stage, utcnow
from ..postcard_models import PostcardBatch, PostcardCard, PostcardEvent, PostcardResponse, PostcardSale
from .deals import create_deal

MARKETS = {"Richmond": "richmond", "Roanoke": "roanoke"}
PREVIEW_SOURCE = "Fictional homeowner proof"
DRY_RUN_SOURCE = "CSV dry run"
PILOT_SOURCE = "Internal live postcard pilot"
PREVIEW_EMAIL = re.compile(r"[^\s@]+@(?:[a-z0-9-]+\.)+invalid", re.IGNORECASE)


def token_for(card_id: str) -> str:
    return hmac.new(settings.secret_key.encode(), f"postcard-preview:{card_id}".encode(), hashlib.sha256).hexdigest()


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def record_event(db: Session, card: PostcardCard, kind: str, reference: str, *, occurred_at=None) -> None:
    criteria = (PostcardEvent.card_id == card.id, PostcardEvent.kind == kind, PostcardEvent.reference == reference)
    if not db.scalar(select(PostcardEvent.id).where(*criteria)):
        db.add(PostcardEvent(card_id=card.id, kind=kind, reference=reference,
                             **({"occurred_at": occurred_at} if occurred_at is not None else {})))


def prior_month():
    first = datetime.now(ZoneInfo("America/New_York")).date().replace(day=1)
    return (first - timedelta(days=1)).replace(day=1)


def seed_preview(db: Session) -> None:
    existing = db.scalar(select(PostcardBatch.id).where(PostcardBatch.source_snapshot == PREVIEW_SOURCE))
    if existing:
        return
    closing_month = prior_month()
    for index, market in enumerate(MARKETS, start=1):
        batch = PostcardBatch(market=market, closing_month=closing_month,
                              source_snapshot=PREVIEW_SOURCE, template_version="Welcome proof v1")
        db.add(batch)
        db.flush()
        address = f"{100 + index} Fictional Sample Avenue"
        db.add(PostcardSale(batch_id=batch.id, deed_ref=f"proof-{index}", address_key=f"proof-addr-{index}",
                           address=address, city=market, region="VA", postal_code="00000",
                           sold_on=closing_month.replace(day=12), price=350000))
        if index == 1:
            db.add(PostcardSale(batch_id=batch.id, deed_ref="proof-held", address_key="proof-addr-held",
                               address="999 Fictional Review Avenue", unit="2B", city=market, region="VA",
                               postal_code="00000", sold_on=closing_month.replace(day=14), price=260000,
                               hold_reason="Sale evidence missing in the fictional import"))
        pipeline = Pipeline(key=f"postcard_preview_{MARKETS[market]}", name=f"{market} postcard inquiries (test)",
                            lob=LOB.b2c, kind="sale")
        pipeline.stages.append(Stage(key="intake", name="Showroom intake"))
        db.add(pipeline)
    db.flush()


def approve_batch(db: Session, batch: PostcardBatch, user_id: int) -> None:
    if batch.state != "draft":
        return
    sales = db.scalars(select(PostcardSale).where(PostcardSale.batch_id == batch.id,
                                                 PostcardSale.hold_reason.is_(None))).all()
    if not sales:
        raise ValueError("No qualified fictional addresses to approve.")
    for sale in sales:
        card_id = token_hex(16)
        card = PostcardCard(id=card_id, sale_id=sale.id, token_hash=token_hash(token_for(card_id)))
        db.add(card)
        record_event(db, card, "Approved", "manifest")
    batch.state = "approved"
    batch.approved_at = utcnow()
    batch.approved_by_id = user_id


def simulate_release(db: Session, batch: PostcardBatch) -> None:
    if batch.state == "released":
        return
    if batch.state != "approved":
        raise ValueError("Approve the fictional batch before simulating release.")
    cards = db.scalars(select(PostcardCard).join(PostcardSale).where(PostcardSale.batch_id == batch.id)).all()
    for card in cards:
        card.provider_ref = f"sim-{card.id}"
        record_event(db, card, "Accepted by simulator", "simulated-release")
    batch.state = "released"
    batch.released_at = utcnow()


def find_released_card(db: Session, token: str, *, lock: bool = False) -> PostcardCard | None:
    if not re.fullmatch(r"[0-9a-f]{64}", token):
        return None
    query = (select(PostcardCard).join(PostcardSale).join(PostcardBatch)
             .where(PostcardCard.token_hash == token_hash(token),
                    or_(
                        PostcardBatch.state.in_(("approved", "released")) & (PostcardBatch.source_snapshot == PREVIEW_SOURCE),
                        (PostcardBatch.state == "approved") & (PostcardBatch.source_snapshot == DRY_RUN_SOURCE)
                        & settings.postcard_dry_run_enabled,
                        PostcardBatch.state.in_(("approved", "released"))
                        & (PostcardBatch.source_snapshot == PILOT_SOURCE) & settings.postcard_live_pilot_enabled,
                    )))
    return db.scalar(query.with_for_update(of=PostcardCard) if lock else query)


def route_response(db: Session, card: PostcardCard, *, visit: str, email: str, name: str,
                   market: str, wants_help: bool) -> None:
    """A card/email pair can opt in later, while retries keep the first attribution."""
    if db.bind.dialect.name == "postgresql":
        key = int.from_bytes(hashlib.sha256(email.encode()).digest()[:8], "big", signed=True)
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})
    response = db.scalar(select(PostcardResponse).where(PostcardResponse.card_id == card.id,
                                                        PostcardResponse.email == email))
    if response:
        if response.wants_help or not wants_help:
            return
        response.wants_help = True
        response.market = market
    else:
        response = PostcardResponse(card_id=card.id, visit_ref=visit, email=email, name=name,
                                    market=market, wants_help=wants_help, state="Recorded")
        db.add(response)
    matches = db.scalars(select(Contact).where(or_(func.lower(Contact.email) == email,
                                                   func.lower(Contact.email_alt) == email)).limit(2)).all()
    if len(matches) > 1:
        response.state = "Review contact match"
        return
    contact = matches[0] if matches else Contact(first_name=name, email=email, source="postcard_preview")
    if not matches:
        db.add(contact)
        db.flush()
    response.contact_id = contact.id
    if not wants_help:
        return
    if contact.email_consent is False:
        response.state = "Review contact permission"
        return
    already_open = db.scalar(select(Deal.id).where(Deal.contact_id == contact.id, Deal.closed_at.is_(None)))
    if contact.owner_id or already_open:
        response.state = "Review existing ownership"
        return
    pipeline = db.scalar(select(Pipeline).where(Pipeline.key == f"postcard_preview_{MARKETS[market]}"))
    if not pipeline or not pipeline.active or not pipeline.stages:
        response.state = "Review showroom routing"
        return
    deal = create_deal(db, title="New homeowner furniture inquiry (test)", pipeline=pipeline, contact_id=contact.id,
                       owner=None, origin_type="lead_source", origin_ref="postcard_preview")
    response.deal_id = deal.id
    response.state = "Showroom lead"
