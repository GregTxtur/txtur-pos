"""Database records for the new-homeowner postcard preview."""
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import JSON, Boolean, Date, DateTime, ForeignKey, Numeric, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base
from .models import utcnow


class PostcardBatch(Base):
    __tablename__ = "postcard_batches"
    id: Mapped[int] = mapped_column(primary_key=True)
    market: Mapped[str] = mapped_column(String(20))
    closing_month: Mapped[date] = mapped_column(Date)
    source_snapshot: Mapped[str] = mapped_column(String(80))
    template_version: Mapped[str] = mapped_column(String(40))
    campaign_key: Mapped[str] = mapped_column(String(40), default="legacy", server_default="legacy")
    state: Mapped[str] = mapped_column(String(20), default="draft")
    approved_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    scheduled_on: Mapped[date | None] = mapped_column(Date)
    approved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    released_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    __table_args__ = (UniqueConstraint("market", "closing_month", "source_snapshot", "campaign_key", name="uq_postcard_batch_campaign"),)


class PostcardSale(Base):
    __tablename__ = "postcard_sales"
    id: Mapped[int] = mapped_column(primary_key=True)
    batch_id: Mapped[int] = mapped_column(ForeignKey("postcard_batches.id"), index=True)
    deed_ref: Mapped[str] = mapped_column(String(100))
    address_key: Mapped[str] = mapped_column(String(255))
    address: Mapped[str] = mapped_column(String(255))
    unit: Mapped[str | None] = mapped_column(String(30))
    city: Mapped[str] = mapped_column(String(80))
    region: Mapped[str] = mapped_column(String(2))
    postal_code: Mapped[str] = mapped_column(String(10))
    sold_on: Mapped[date] = mapped_column(Date)
    price: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    hold_reason: Mapped[str | None] = mapped_column(String(160))
    source_url: Mapped[str | None] = mapped_column(String(500))
    __table_args__ = (UniqueConstraint("deed_ref", "address_key"),)


class PostcardCard(Base):
    __tablename__ = "postcard_cards"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    sale_id: Mapped[int] = mapped_column(ForeignKey("postcard_sales.id"), unique=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    provider_ref: Mapped[str | None] = mapped_column(String(80), unique=True)
    sale: Mapped[PostcardSale] = relationship()


class PostcardEvent(Base):
    __tablename__ = "postcard_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    card_id: Mapped[str] = mapped_column(ForeignKey("postcard_cards.id"), index=True)
    kind: Mapped[str] = mapped_column(String(30))
    reference: Mapped[str] = mapped_column(String(80))
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    __table_args__ = (UniqueConstraint("card_id", "kind", "reference"),)


class PostcardResponse(Base):
    __tablename__ = "postcard_responses"
    id: Mapped[int] = mapped_column(primary_key=True)
    card_id: Mapped[str] = mapped_column(ForeignKey("postcard_cards.id"), index=True)
    visit_ref: Mapped[str] = mapped_column(String(80))
    name: Mapped[str] = mapped_column(String(100))
    email: Mapped[str] = mapped_column(String(255))
    wants_help: Mapped[bool] = mapped_column(Boolean)
    market: Mapped[str] = mapped_column(String(20))
    state: Mapped[str] = mapped_column(String(40))
    contact_id: Mapped[int | None] = mapped_column(ForeignKey("contacts.id", ondelete="SET NULL"))
    deal_id: Mapped[int | None] = mapped_column(ForeignKey("deals.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    __table_args__ = (UniqueConstraint("card_id", "email"),)


class PostcardIntake(Base):
    __tablename__ = "postcard_intake"
    id: Mapped[int] = mapped_column(primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(64), unique=True)
    filename: Mapped[str] = mapped_column(String(160))
    sender: Mapped[str] = mapped_column(String(255))
    closing_month: Mapped[date | None] = mapped_column(Date)
    outcome: Mapped[str] = mapped_column(String(20))
    accepted: Mapped[int] = mapped_column(default=0)
    held: Mapped[int] = mapped_column(default=0)
    rejected: Mapped[int] = mapped_column(default=0)
    issues: Mapped[list] = mapped_column(JSON, default=list)
    messages: Mapped[list] = mapped_column(JSON, default=list)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class HomeownerRequest(Base):
    __tablename__ = "homeowner_requests"
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    dedupe_key: Mapped[str] = mapped_column(String(64), unique=True)
    card_id: Mapped[str | None] = mapped_column(ForeignKey("postcard_cards.id"), index=True)
    visit_ref: Mapped[str | None] = mapped_column(String(80))
    name: Mapped[str] = mapped_column(String(100))
    email: Mapped[str] = mapped_column(String(255))
    zip_code: Mapped[str] = mapped_column(String(5))
    shopping: Mapped[str] = mapped_column(String(1000))
    preference: Mapped[str] = mapped_column(String(20))
    market: Mapped[str | None] = mapped_column(String(20))
    state: Mapped[str] = mapped_column(String(60))
    contact_id: Mapped[int | None] = mapped_column(ForeignKey("contacts.id", ondelete="SET NULL"))
    deal_id: Mapped[int | None] = mapped_column(ForeignKey("deals.id", ondelete="SET NULL"))
    appointment: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
