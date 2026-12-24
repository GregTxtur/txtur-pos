"""Txtur CRM data model. Vocabulary follows nomenclature.md:
Contact, Account, Deal, Pipeline, Stage, Pitch, Cadence, Task, Activity, Origin,
Order, Touchpoint, Offer, Owner, Role, Line of Business (LOB).
"""
from __future__ import annotations

import enum
from datetime import datetime, timedelta, timezone

from sqlalchemy import (JSON, Boolean, DateTime, Enum, ForeignKey, Integer, Numeric,
                        String, Text, UniqueConstraint, Index)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class LOB(str, enum.Enum):
    b2c = "b2c"
    b2b_direct = "b2b_direct"
    b2b_cm = "b2b_cm"
    hosp_restaurant = "hosp_restaurant"
    hosp_hotel = "hosp_hotel"


LOB_LABELS = {
    LOB.b2c: "B2C Retail",
    LOB.b2b_direct: "B2B Direct Branded",
    LOB.b2b_cm: "B2B Contract Mfg",
    LOB.hosp_restaurant: "Restaurants",
    LOB.hosp_hotel: "Hotel",
}


class Role(str, enum.Enum):
    admin = "admin"
    sales = "sales"
    ops = "ops"
    marketing = "marketing"
    readonly = "readonly"


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class User(TimestampMixin, Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    entra_oid: Mapped[str | None] = mapped_column(String(64), unique=True)
    email: Mapped[str] = mapped_column(String(255), unique=True)
    display_name: Mapped[str] = mapped_column(String(255))
    roles: Mapped[list] = mapped_column(JSON, default=list)          # ["admin", "sales"]
    lobs: Mapped[list] = mapped_column(JSON, default=list)           # LOBs this user primarily works
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    on_pitch_roster: Mapped[bool] = mapped_column(Boolean, default=False)
    graph_refresh_token: Mapped[str | None] = mapped_column(Text)   # encrypted at rest by auth layer
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    autolog_email: Mapped[bool] = mapped_column(Boolean, default=True)   # scan Outlook for mail with known contacts

    def has_role(self, *roles: str) -> bool:
        if "admin" in self.roles:
            return True
        return any(r in self.roles for r in roles)

    @property
    def initials(self) -> str:
        parts = self.display_name.split()
        return "".join(p[0] for p in parts[:2]).upper() if parts else "?"


class Account(TimestampMixin, Base):
    __tablename__ = "accounts"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255), index=True)
    kind: Mapped[str] = mapped_column(String(20), default="household")   # household | company
    website: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(32))
    email: Mapped[str | None] = mapped_column(String(255))
    industry: Mapped[str | None] = mapped_column(String(100))        # interior design, hospitality, senior living, developer…
    business_type: Mapped[str | None] = mapped_column(String(100))   # e.g. design firm, GC, property mgmt
    employee_count: Mapped[str | None] = mapped_column(String(20))
    resale_certificate: Mapped[bool] = mapped_column(Boolean, default=False)
    payment_terms: Mapped[str | None] = mapped_column(String(50))
    billing_email: Mapped[str | None] = mapped_column(String(255))
    billing_address: Mapped[str | None] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    address1: Mapped[str | None] = mapped_column(String(255))
    address2: Mapped[str | None] = mapped_column(String(255))
    city: Mapped[str | None] = mapped_column(String(100))
    state: Mapped[str | None] = mapped_column(String(50))
    postal_code: Mapped[str | None] = mapped_column(String(20))
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    notes: Mapped[str | None] = mapped_column(Text)
    primary_contact_id: Mapped[int | None] = mapped_column(Integer)   # FK-less to avoid cycle; validated in code
    owner: Mapped[User | None] = relationship()
    contacts: Mapped[list[Contact]] = relationship(back_populates="account", order_by="Contact.last_name, Contact.first_name")

    @property
    def is_company(self) -> bool:
        return self.kind == "company"

    @property
    def label(self) -> str:
        return "Firm" if self.is_company else "Household"

    @property
    def primary_contact(self) -> "Contact | None":
        for c in self.contacts:
            if c.id == self.primary_contact_id:
                return c
        return self.contacts[0] if self.contacts else None

    @property
    def initials(self) -> str:
        parts = [p for p in self.name.replace("&", " ").split() if p and p.lower() not in ("household", "the")]
        return "".join(p[0] for p in parts[:2]).upper() or "?"

    @property
    def retail_spend(self) -> float:
        return sum(c.retail_spend for c in self.contacts)

    @property
    def hospitality_spend(self) -> float:
        return sum(float(c.spend_hospitality or 0) for c in self.contacts)

    @property
    def order_count(self) -> int:
        return sum(c.order_count or 0 for c in self.contacts)


class Contact(TimestampMixin, Base):
    __tablename__ = "contacts"
    id: Mapped[int] = mapped_column(primary_key=True)
    first_name: Mapped[str] = mapped_column(String(100), default="")
    last_name: Mapped[str] = mapped_column(String(100), default="", index=True)
    email: Mapped[str | None] = mapped_column(String(255), index=True)       # primary, normalized lower
    email_alt: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(32), index=True)        # primary, digits only
    phone_alt: Mapped[str | None] = mapped_column(String(32))
    address1: Mapped[str | None] = mapped_column(String(255))
    address2: Mapped[str | None] = mapped_column(String(255))
    city: Mapped[str | None] = mapped_column(String(100))
    state: Mapped[str | None] = mapped_column(String(50))
    postal_code: Mapped[str | None] = mapped_column(String(20))
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id"))
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))          # primary Txtur contact
    owner2_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))         # secondary Txtur contact
    record_kind: Mapped[str] = mapped_column(String(10), default="personal")     # personal | business
    contact_type: Mapped[str | None] = mapped_column(String(40))                 # see CONTACT_TYPES
    contact_type_other: Mapped[str | None] = mapped_column(String(100))
    spend_retail: Mapped[float | None] = mapped_column(Numeric(12, 2))           # estimated lifetime, furniture
    spend_hospitality: Mapped[float | None] = mapped_column(Numeric(12, 2))      # estimated lifetime, Stock + FS1
    spend_retail_calc: Mapped[float | None] = mapped_column(Numeric(12, 2))      # computed from synced orders
    order_count: Mapped[int] = mapped_column(Integer, default=0)
    first_order_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_order_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    title: Mapped[str | None] = mapped_column(String(100))                       # job title (business contacts)
    source: Mapped[str | None] = mapped_column(String(50))                   # first origin / lead source
    tags: Mapped[list] = mapped_column(JSON, default=list)
    email_consent: Mapped[bool | None] = mapped_column(Boolean)              # None = unknown
    sms_consent: Mapped[bool | None] = mapped_column(Boolean)
    notes: Mapped[str | None] = mapped_column(Text)
    # derived flags, maintained by services
    is_furniture_customer: Mapped[bool] = mapped_column(Boolean, default=False)
    is_restaurant_guest: Mapped[bool] = mapped_column(Boolean, default=False)
    is_hotel_guest: Mapped[bool] = mapped_column(Boolean, default=False)
    last_touch_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    shopify_customer_id: Mapped[str | None] = mapped_column(String(64), index=True)
    chatwoot_contact_id: Mapped[str | None] = mapped_column(String(64))

    account: Mapped[Account | None] = relationship(back_populates="contacts")
    owner: Mapped[User | None] = relationship(foreign_keys=[owner_id])
    owner2: Mapped[User | None] = relationship(foreign_keys=[owner2_id])
    phones: Mapped[list[ContactPhone]] = relationship(back_populates="contact", cascade="all, delete-orphan",
                                                      order_by="desc(ContactPhone.is_primary), ContactPhone.id")
    relationships_out: Mapped[list[ContactRelationship]] = relationship(
        foreign_keys="ContactRelationship.contact_id", back_populates="contact", cascade="all, delete-orphan")
    relationships_in: Mapped[list[ContactRelationship]] = relationship(
        foreign_keys="ContactRelationship.other_id", back_populates="other", cascade="all, delete-orphan")
    deals: Mapped[list[Deal]] = relationship(back_populates="contact", order_by="desc(Deal.opened_at)")
    activities: Mapped[list[Activity]] = relationship(back_populates="contact", order_by="desc(Activity.occurred_at)")
    files: Mapped[list[File]] = relationship(back_populates="contact", order_by="desc(File.created_at)")
    touchpoints: Mapped[list[Touchpoint]] = relationship(back_populates="contact", order_by="desc(Touchpoint.occurred_at)")
    tasks: Mapped[list[Task]] = relationship(back_populates="contact")
    orders: Mapped[list[Order]] = relationship(back_populates="contact", order_by="desc(Order.placed_at)")

    @property
    def full_name(self) -> str:
        n = f"{self.first_name} {self.last_name}".strip()
        return n or self.email or self.phone or f"Contact #{self.id}"

    @property
    def initials(self) -> str:
        return "".join(p[0] for p in [self.first_name, self.last_name] if p).upper() or "?"

    @property
    def retail_spend(self) -> float:
        """Synced order total when we have it, otherwise the hand-entered estimate."""
        if self.spend_retail_calc is not None:
            return float(self.spend_retail_calc)
        return float(self.spend_retail or 0)

    @property
    def spend_total(self) -> float:
        return self.retail_spend + float(self.spend_hospitality or 0)

    @property
    def contact_type_label(self) -> str:
        if self.contact_type == "other":
            return self.contact_type_other or "Other"
        return CONTACT_TYPES.get(self.contact_type or "", "")

    @property
    def relationships(self) -> list[tuple[str, "Contact"]]:
        """(label, other contact) pairs from both directions, with the inverse label for incoming links."""
        out = [(r.label, r.other) for r in self.relationships_out]
        out += [(RELATIONSHIP_INVERSE.get(r.label, r.label), r.contact) for r in self.relationships_in]
        return out

    @property
    def household_partner(self) -> "Contact | None":
        for label, other in self.relationships:
            if label in ("spouse", "partner"):
                return other
        return None

    @property
    def primary_phone(self) -> "ContactPhone | None":
        for ph in self.phones:
            if ph.is_primary:
                return ph
        return self.phones[0] if self.phones else None


CONTACT_TYPES = {
    "residential": "Residential",
    "id_residential": "Interior designer — residential",
    "id_commercial": "Interior designer — commercial",
    "id_mixed": "Interior designer — mixed practice",
    "developer": "Developer",
    "facility_manager": "Facility manager",
    "other": "Other",
}

PHONE_LABELS = ["Mobile", "Home", "Work", "Other"]

RELATIONSHIP_LABELS = {
    "spouse": "Spouse", "partner": "Partner", "family": "Family member", "colleague": "Colleague",
    "assistant_of": "Assistant of", "manager_of": "Manager of", "referred_by": "Referred by", "friend": "Friend",
}
# label shown from the other person's side
RELATIONSHIP_INVERSE = {"spouse": "spouse", "partner": "partner", "family": "family", "colleague": "colleague",
                        "assistant_of": "assisted_by", "manager_of": "reports_to", "referred_by": "referred",
                        "friend": "friend"}
RELATIONSHIP_DISPLAY = {**{k: v for k, v in RELATIONSHIP_LABELS.items()},
                        "assisted_by": "Assisted by", "reports_to": "Reports to", "referred": "Referred"}


class ContactRelationship(Base):
    __tablename__ = "contact_relationships"
    id: Mapped[int] = mapped_column(primary_key=True)
    contact_id: Mapped[int] = mapped_column(ForeignKey("contacts.id"), index=True)
    other_id: Mapped[int] = mapped_column(ForeignKey("contacts.id"), index=True)
    label: Mapped[str] = mapped_column(String(20))
    note: Mapped[str | None] = mapped_column(String(255))
    contact: Mapped[Contact] = relationship(foreign_keys=[contact_id], back_populates="relationships_out")
    other: Mapped[Contact] = relationship(foreign_keys=[other_id], back_populates="relationships_in")
    __table_args__ = (UniqueConstraint("contact_id", "other_id", "label"),)


class ContactPhone(Base):
    __tablename__ = "contact_phones"
    id: Mapped[int] = mapped_column(primary_key=True)
    contact_id: Mapped[int] = mapped_column(ForeignKey("contacts.id"), index=True)
    number: Mapped[str] = mapped_column(String(32), index=True)      # digits only
    label: Mapped[str] = mapped_column(String(20), default="Mobile")
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    can_text: Mapped[bool] = mapped_column(Boolean, default=True)
    contact: Mapped[Contact] = relationship(back_populates="phones")


class Pipeline(TimestampMixin, Base):
    __tablename__ = "pipelines"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(50), unique=True)     # retail_sale, order_fulfillment, pitch_reservation
    name: Mapped[str] = mapped_column(String(100))
    lob: Mapped[LOB] = mapped_column(Enum(LOB, native_enum=False, length=20))
    kind: Mapped[str] = mapped_column(String(20), default="sale")  # sale | fulfillment | pitch
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    stages: Mapped[list[Stage]] = relationship(back_populates="pipeline", order_by="Stage.sort_order",
                                               cascade="all, delete-orphan")


class Stage(TimestampMixin, Base):
    __tablename__ = "stages"
    id: Mapped[int] = mapped_column(primary_key=True)
    pipeline_id: Mapped[int] = mapped_column(ForeignKey("pipelines.id"))
    key: Mapped[str] = mapped_column(String(50))
    name: Mapped[str] = mapped_column(String(100))
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    is_won: Mapped[bool] = mapped_column(Boolean, default=False)
    is_lost: Mapped[bool] = mapped_column(Boolean, default=False)
    is_parked: Mapped[bool] = mapped_column(Boolean, default=False)
    color: Mapped[str | None] = mapped_column(String(20))
    # Cadence: [{"offset_hours": 24, "title": "...", "body": "...", "for": "owner|ops"}]
    cadence: Mapped[list] = mapped_column(JSON, default=list)
    # Tasks created immediately on entry: [{"title": "...", "body": "..."}]
    entry_tasks: Mapped[list] = mapped_column(JSON, default=list)
    pipeline: Mapped[Pipeline] = relationship(back_populates="stages")
    __table_args__ = (UniqueConstraint("pipeline_id", "key"),)

    @property
    def is_closed(self) -> bool:
        return self.is_won or self.is_lost


class Deal(TimestampMixin, Base):
    __tablename__ = "deals"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(255))
    contact_id: Mapped[int | None] = mapped_column(ForeignKey("contacts.id"), index=True)
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id"))
    pipeline_id: Mapped[int] = mapped_column(ForeignKey("pipelines.id"), index=True)
    stage_id: Mapped[int] = mapped_column(ForeignKey("stages.id"), index=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    lob: Mapped[LOB] = mapped_column(Enum(LOB, native_enum=False, length=20))
    value: Mapped[float | None] = mapped_column(Numeric(12, 2))
    origin_type: Mapped[str | None] = mapped_column(String(20))   # lead_source | pitch | deal
    origin_ref: Mapped[str | None] = mapped_column(String(100))   # lead source name, pitch key, or deal id
    parent_deal_id: Mapped[int | None] = mapped_column(ForeignKey("deals.id"))
    touchpoint_id: Mapped[int | None] = mapped_column(ForeignKey("touchpoints.id"))  # e.g. the reservation
    opened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    stage_entered_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    outcome: Mapped[str | None] = mapped_column(String(20))        # won | lost
    lost_reason: Mapped[str | None] = mapped_column(String(255))
    sort_index: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str | None] = mapped_column(Text)
    shopify_draft_order_id: Mapped[str | None] = mapped_column(String(64))

    contact: Mapped[Contact | None] = relationship(back_populates="deals")
    account: Mapped[Account | None] = relationship()
    pipeline: Mapped[Pipeline] = relationship()
    stage: Mapped[Stage] = relationship()
    owner: Mapped[User | None] = relationship()
    touchpoint: Mapped[Touchpoint | None] = relationship()
    tasks: Mapped[list[Task]] = relationship(back_populates="deal", order_by="Task.due_at")
    activities: Mapped[list[Activity]] = relationship(back_populates="deal", order_by="desc(Activity.occurred_at)")
    files: Mapped[list[File]] = relationship(back_populates="deal", order_by="desc(File.created_at)")
    children: Mapped[list[Deal]] = relationship(back_populates="parent", foreign_keys=[parent_deal_id])
    parent: Mapped[Deal | None] = relationship(back_populates="children", remote_side=[id], foreign_keys=[parent_deal_id])

    @property
    def days_in_stage(self) -> int:
        return (utcnow() - self.stage_entered_at).days

    @property
    def is_open(self) -> bool:
        return self.closed_at is None


class Task(TimestampMixin, Base):
    __tablename__ = "tasks"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(255))
    body: Mapped[str | None] = mapped_column(Text)
    deal_id: Mapped[int | None] = mapped_column(ForeignKey("deals.id"), index=True)
    contact_id: Mapped[int | None] = mapped_column(ForeignKey("contacts.id"), index=True)
    owner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    source: Mapped[str] = mapped_column(String(20), default="manual")   # cadence | manual | pitch | entry
    cadence_key: Mapped[str | None] = mapped_column(String(100))         # stage_id:offset so we don't duplicate
    deal: Mapped[Deal | None] = relationship(back_populates="tasks")
    contact: Mapped[Contact | None] = relationship(back_populates="tasks")
    owner: Mapped[User | None] = relationship()

    @property
    def is_overdue(self) -> bool:
        return self.done_at is None and self.due_at is not None and self.due_at < utcnow()

    @property
    def due_label(self) -> str:
        if not self.due_at:
            return ""
        from zoneinfo import ZoneInfo
        from .config import settings
        tz = ZoneInfo(settings.timezone)
        d, today = self.due_at.astimezone(tz).date(), datetime.now(tz).date()
        if d == today:
            return "today"
        if d == today + timedelta(days=1):
            return "tomorrow"
        if d < today:
            n = (today - d).days
            return f"{n}d overdue"
        return self.due_at.astimezone(tz).strftime("%a %b %-d")


class Activity(TimestampMixin, Base):
    __tablename__ = "activities"
    id: Mapped[int] = mapped_column(primary_key=True)
    contact_id: Mapped[int | None] = mapped_column(ForeignKey("contacts.id"), index=True)
    deal_id: Mapped[int | None] = mapped_column(ForeignKey("deals.id"), index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str] = mapped_column(String(20))    # note | call | email | meeting | stage_change | system | chat | offer
    subject: Mapped[str | None] = mapped_column(String(255))
    body: Mapped[str | None] = mapped_column(Text)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    external_ref: Mapped[str | None] = mapped_column(String(255))   # Graph message id, Chatwoot conv id, Shopify id
    external_url: Mapped[str | None] = mapped_column(String(500))
    direction: Mapped[str | None] = mapped_column(String(10))       # inbound | outbound (email)
    meta: Mapped[dict] = mapped_column(JSON, default=dict)           # email: mailbox_user_id, message_id, attachments[]
    contact: Mapped[Contact | None] = relationship(back_populates="activities")
    deal: Mapped[Deal | None] = relationship(back_populates="activities")
    user: Mapped[User | None] = relationship()
    files: Mapped[list[File]] = relationship(back_populates="activity")

    @property
    def attachments(self) -> list[dict]:
        return (self.meta or {}).get("attachments") or []

    @property
    def saved_attachment_ids(self) -> set[str]:
        return {f.source_ref for f in self.files if f.source_ref}


class File(TimestampMixin, Base):
    """A document kept for a contact/deal/account: saved email attachment or manual upload. Bytes live in S3."""
    __tablename__ = "files"
    id: Mapped[int] = mapped_column(primary_key=True)
    contact_id: Mapped[int | None] = mapped_column(ForeignKey("contacts.id"), index=True)
    deal_id: Mapped[int | None] = mapped_column(ForeignKey("deals.id"), index=True)
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id"), index=True)
    activity_id: Mapped[int | None] = mapped_column(ForeignKey("activities.id"), index=True)
    uploaded_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    name: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str | None] = mapped_column(String(120))
    size: Mapped[int] = mapped_column(Integer, default=0)
    storage_key: Mapped[str] = mapped_column(String(500), unique=True)
    source: Mapped[str] = mapped_column(String(20), default="upload")   # upload | email
    source_ref: Mapped[str | None] = mapped_column(String(255))          # Graph attachment id for email
    note: Mapped[str | None] = mapped_column(String(255))
    contact: Mapped[Contact | None] = relationship(back_populates="files")
    deal: Mapped[Deal | None] = relationship(back_populates="files")
    account: Mapped[Account | None] = relationship()
    activity: Mapped[Activity | None] = relationship(back_populates="files")
    uploaded_by: Mapped[User | None] = relationship()

    @property
    def size_label(self) -> str:
        return human_size(self.size)

    @property
    def icon(self) -> str:
        ct = (self.content_type or "").lower(); n = self.name.lower()
        if ct.startswith("image/"): return "image"
        if "pdf" in ct or n.endswith(".pdf"): return "pdf"
        if n.endswith((".dwg", ".dxf", ".skp", ".rvt")): return "cad"
        if n.endswith((".xls", ".xlsx", ".csv")): return "sheet"
        if n.endswith((".doc", ".docx")): return "doc"
        return "file"


def human_size(n: int | None) -> str:
    n = n or 0
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} GB"


class Touchpoint(TimestampMixin, Base):
    __tablename__ = "touchpoints"
    id: Mapped[int] = mapped_column(primary_key=True)
    contact_id: Mapped[int] = mapped_column(ForeignKey("contacts.id"), index=True)
    lob: Mapped[LOB] = mapped_column(Enum(LOB, native_enum=False, length=20))
    system: Mapped[str] = mapped_column(String(20))   # opentable | toast | cloudbeds | shopify | chatwoot
    kind: Mapped[str] = mapped_column(String(20))     # reservation | visit | check | stay | order | chat
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)  # reservation datetime for reservations
    location: Mapped[str | None] = mapped_column(String(100))   # Stock Roanoke, Stock RVA, FS1
    party_size: Mapped[int | None] = mapped_column(Integer)
    amount: Mapped[float | None] = mapped_column(Numeric(12, 2))
    status: Mapped[str | None] = mapped_column(String(30))      # booked | seated | cancelled | no_show | completed
    external_id: Mapped[str | None] = mapped_column(String(128))
    raw: Mapped[dict] = mapped_column(JSON, default=dict)
    contact: Mapped[Contact] = relationship(back_populates="touchpoints")
    __table_args__ = (Index("ix_touchpoint_ext", "system", "external_id", unique=True),)


class Order(TimestampMixin, Base):
    """One customer order. Header comes from Shopify when available; furniture production detail from Airtable.
    Keyed by order_number (the Shopify order # that Airtable also carries)."""
    __tablename__ = "orders"
    id: Mapped[int] = mapped_column(primary_key=True)
    contact_id: Mapped[int | None] = mapped_column(ForeignKey("contacts.id"), index=True)
    deal_id: Mapped[int | None] = mapped_column(ForeignKey("deals.id"), index=True)
    order_number: Mapped[str | None] = mapped_column(String(64), unique=True, index=True)   # Shopify "#4666" stored as "4666"
    shopify_id: Mapped[str | None] = mapped_column(String(64), unique=True)
    kind: Mapped[str] = mapped_column(String(12), default="order")      # order | draft
    category: Mapped[str] = mapped_column(String(12), default="retail") # furniture | retail (cash & carry) | hospitality
    lob: Mapped[LOB] = mapped_column(Enum(LOB, native_enum=False, length=20), default=LOB.b2c)
    customer_name: Mapped[str | None] = mapped_column(String(255))
    customer_email: Mapped[str | None] = mapped_column(String(255), index=True)
    customer_phone: Mapped[str | None] = mapped_column(String(64))
    placed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    total: Mapped[float | None] = mapped_column(Numeric(12, 2))
    subtotal: Mapped[float | None] = mapped_column(Numeric(12, 2))
    currency: Mapped[str] = mapped_column(String(3), default="USD")
    financial_status: Mapped[str | None] = mapped_column(String(30))     # Shopify: paid, partially_paid, refunded…
    fulfillment_status: Mapped[str | None] = mapped_column(String(30))   # Shopify: fulfilled, partial, unfulfilled
    fulfilled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    location: Mapped[str | None] = mapped_column(String(120))            # Roanoke / Richmond / web
    sales_contact: Mapped[str | None] = mapped_column(String(255))       # salesperson name(s)
    payment_status: Mapped[str | None] = mapped_column(String(120))      # Airtable Payment
    status_master: Mapped[str | None] = mapped_column(String(120))       # Airtable STATUS MASTER (worst line)
    delivery_status: Mapped[str | None] = mapped_column(String(120))
    delivery_type: Mapped[str | None] = mapped_column(String(120))
    delivery_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    delivery_address: Mapped[str | None] = mapped_column(Text)
    need_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    fabric_status: Mapped[str | None] = mapped_column(String(255))
    fabric_eta: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    notes: Mapped[str | None] = mapped_column(Text)
    shopify_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    airtable_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    shopify_url: Mapped[str | None] = mapped_column(String(300))
    raw: Mapped[dict] = mapped_column(JSON, default=dict)
    contact: Mapped[Contact | None] = relationship(back_populates="orders")
    deal: Mapped[Deal | None] = relationship()
    lines: Mapped[list[OrderLine]] = relationship(back_populates="order", cascade="all, delete-orphan",
                                                  order_by="OrderLine.id")

    @property
    def is_furniture(self) -> bool:
        return self.category == "furniture"

    @property
    def display_number(self) -> str:
        return f"#{self.order_number}" if self.order_number else (self.shopify_id or f"order {self.id}")

    @property
    def open_lines(self) -> int:
        return sum(1 for l in self.lines if not l.is_done)


class OrderLine(TimestampMixin, Base):
    """A line item. Airtable 'Active Orders' rows for furniture; Shopify line items for everything else."""
    __tablename__ = "order_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id"), index=True)
    source: Mapped[str] = mapped_column(String(10))                       # airtable | shopify
    external_id: Mapped[str] = mapped_column(String(64))                 # Airtable rec id or Shopify line id
    product_name: Mapped[str | None] = mapped_column(String(255))
    sku: Mapped[str | None] = mapped_column(String(100))
    qty: Mapped[int | None] = mapped_column(Integer)
    unit_price: Mapped[float | None] = mapped_column(Numeric(12, 2))
    total: Mapped[float | None] = mapped_column(Numeric(12, 2))
    so_number: Mapped[str | None] = mapped_column(String(120))           # Chervan S.O. # (free text in Airtable)
    status_master: Mapped[str | None] = mapped_column(String(120))
    entry_status: Mapped[str | None] = mapped_column(String(120))
    delivery_status: Mapped[str | None] = mapped_column(String(120))
    delivery_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    need_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    fabric_status: Mapped[str | None] = mapped_column(String(255))
    fabric_eta: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    customizations: Mapped[str | None] = mapped_column(Text)
    photo_url: Mapped[str | None] = mapped_column(Text)
    status_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    raw: Mapped[dict] = mapped_column(JSON, default=dict)
    order: Mapped[Order] = relationship(back_populates="lines")
    __table_args__ = (UniqueConstraint("source", "external_id"),)

    @property
    def is_done(self) -> bool:
        s = (self.delivery_status or "").lower() + " " + (self.status_master or "").lower()
        return any(k in s for k in ("delivered", "picked up", "fulfilled", "archive", "cancel"))


class IntegrationState(Base):
    """Cursor / last-run bookkeeping per integration."""
    __tablename__ = "integration_state"
    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_success_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cursor: Mapped[str | None] = mapped_column(String(255))
    last_error: Mapped[str | None] = mapped_column(Text)
    stats: Mapped[dict] = mapped_column(JSON, default=dict)


class Pitch(TimestampMixin, Base):
    __tablename__ = "pitches"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(50), unique=True)
    name: Mapped[str] = mapped_column(String(100))
    description: Mapped[str | None] = mapped_column(Text)
    lob_from: Mapped[LOB] = mapped_column(Enum(LOB, native_enum=False, length=20))
    lob_to: Mapped[LOB] = mapped_column(Enum(LOB, native_enum=False, length=20))
    pipeline_id: Mapped[int] = mapped_column(ForeignKey("pipelines.id"))      # the Pitch's own board
    handoff_pipeline_id: Mapped[int | None] = mapped_column(ForeignKey("pipelines.id"))  # where converted deals go
    trigger: Mapped[dict] = mapped_column(JSON, default=dict)   # {"touchpoint_kind": "reservation", "lookahead_days": 7}
    message_subject: Mapped[str | None] = mapped_column(String(255))
    message_template: Mapped[str | None] = mapped_column(Text)  # Jinja-lite: {{ first_name }} {{ reservation_date }} ...
    offer_id: Mapped[int | None] = mapped_column(ForeignKey("offers.id"))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    pipeline: Mapped[Pipeline] = relationship(foreign_keys=[pipeline_id])
    handoff_pipeline: Mapped[Pipeline | None] = relationship(foreign_keys=[handoff_pipeline_id])
    offer: Mapped[Offer | None] = relationship()


class Offer(TimestampMixin, Base):
    __tablename__ = "offers"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(50), unique=True)
    name: Mapped[str] = mapped_column(String(100))
    description: Mapped[str | None] = mapped_column(Text)
    terms: Mapped[str | None] = mapped_column(Text)
    lob: Mapped[LOB | None] = mapped_column(Enum(LOB, native_enum=False, length=20))
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class OfferGrant(TimestampMixin, Base):
    __tablename__ = "offer_grants"
    id: Mapped[int] = mapped_column(primary_key=True)
    offer_id: Mapped[int] = mapped_column(ForeignKey("offers.id"))
    contact_id: Mapped[int] = mapped_column(ForeignKey("contacts.id"), index=True)
    deal_id: Mapped[int | None] = mapped_column(ForeignKey("deals.id"))
    granted_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    granted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    redeemed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    offer: Mapped[Offer] = relationship()
    contact: Mapped[Contact] = relationship()


class ImportRun(TimestampMixin, Base):
    __tablename__ = "import_runs"
    id: Mapped[int] = mapped_column(primary_key=True)
    system: Mapped[str] = mapped_column(String(20))
    filename: Mapped[str | None] = mapped_column(String(255))
    rows_read: Mapped[int] = mapped_column(Integer, default=0)
    contacts_created: Mapped[int] = mapped_column(Integer, default=0)
    contacts_matched: Mapped[int] = mapped_column(Integer, default=0)
    touchpoints_created: Mapped[int] = mapped_column(Integer, default=0)
    skipped: Mapped[int] = mapped_column(Integer, default=0)
    errors: Mapped[list] = mapped_column(JSON, default=list)
    run_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    run_by: Mapped[User | None] = relationship()
