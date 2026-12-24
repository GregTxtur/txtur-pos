"""Delivery projections and internal audit history owned by Thread."""
from datetime import date, datetime

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base
from .models import utcnow


class DeliveryProjection(Base):
    __tablename__ = 'delivery_projections'
    order_id: Mapped[int] = mapped_column(ForeignKey('orders.id', ondelete='CASCADE'), primary_key=True)
    status: Mapped[str] = mapped_column(String(40))
    scheduled_date: Mapped[date | None] = mapped_column(Date)
    scheduled_at: Mapped[str | None] = mapped_column(String(40))
    actual_date: Mapped[date | None] = mapped_column(Date)
    reconnect_due: Mapped[date | None] = mapped_column(Date)
    reconnect_started: Mapped[bool] = mapped_column(Boolean, default=False)
    reconnect_state: Mapped[str] = mapped_column(String(40), default='Waiting for delivery')
    review_reason: Mapped[str | None] = mapped_column(String(255))
    source_records: Mapped[list] = mapped_column(JSON, default=list)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class DeliveryAudit(Base):
    __tablename__ = 'delivery_audit'
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey('orders.id', ondelete='CASCADE'), index=True)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    source: Mapped[str] = mapped_column(String(40))
    before: Mapped[dict] = mapped_column(JSON, default=dict)
    after: Mapped[dict] = mapped_column(JSON, default=dict)
