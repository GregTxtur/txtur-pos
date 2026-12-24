"""Website chat (Chatwoot) ↔ CRM.

Everything the CRM does with a chat lives here so the webhook router and the Action Panel share one
set of rules: which page a visitor chatted from, how a conversation is stored as a transcript, how an
anonymous visitor becomes a Contact, and how we talk back to Chatwoot (private notes, labels).
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from urllib.parse import urlparse

import httpx
from sqlalchemy.orm import Session

from ..config import settings
from ..models import LOB, Activity, Contact, Deal, File, Pipeline, Task, Touchpoint, User, utcnow
from .contacts import find_contact, norm_email, norm_phone

log = logging.getLogger(__name__)

PLACEHOLDER_TAG = "web-visitor"          # on a Contact we made for an anonymous chatter
CHAT_LABELS = ("lead", "trade", "commercial", "showroom", "service")   # Chatwoot labels the CRM understands
LABEL_TITLES = {
    "lead": "Follow up web chat lead",
    "trade": "Follow up trade inquiry from web chat",
    "commercial": "Follow up commercial / B2B inquiry from web chat",
    "showroom": "Follow up showroom visit from web chat",
    "service": "Follow up service question from web chat",
}
LABEL_TAGS = {"trade": "trade", "commercial": "commercial", "showroom": "web-showroom", "lead": "web-lead",
              "service": "web-service"}

# ---------------------------------------------------------------------------
# Where did they chat from?  Path pattern → (label, tag, lob). First match wins.
# ---------------------------------------------------------------------------
PAGE_MAP: list[tuple[str, str, str, LOB]] = [
    (r"/(pages/)?trade",                         "Trade / designer program", "trade",        LOB.b2b_direct),
    (r"/(pages/)?(commercial|contract|b2b|wholesale|hospitality-furniture)", "Commercial / contract", "commercial", LOB.b2b_cm),
    (r"/(pages/)?(showroom|visit|roanoke|richmond|rva)", "Showroom",        "web-showroom", LOB.b2c),
    (r"/(pages/)?stock",                         "Stock restaurant",         "stock",        LOB.hosp_restaurant),
    (r"/(pages/)?(fire-?station|hotel|fs1)",     "Fire Station One hotel",   "hotel",        LOB.hosp_hotel),
    (r"/(pages/)?upcycle",                       "Upcycle",                  "upcycle",      LOB.b2c),
    (r"/(products|product|collections|collection|shop)/", "Product",        "web-product",  LOB.b2c),
    (r"/(pages/)?(about|story|factory|made-in)", "About / story",            "web-about",    LOB.b2c),
    (r"/(pages/)?contact",                       "Contact page",             "web-contact",  LOB.b2c),
    (r"/blog|/journal",                          "Journal",                  "web-journal",  LOB.b2c),
]


def classify_page(url: str | None) -> dict:
    """Turn the referer URL into something a salesperson can read. Always returns label/tag/lob/path/detail."""
    out = {"label": "Website", "tag": "web-chat", "lob": LOB.b2c, "path": "", "url": url or "", "detail": ""}
    if not url:
        return out
    try:
        p = urlparse(url)
    except ValueError:
        return out
    path = (p.path or "/").rstrip("/") or "/"
    out["path"] = path
    host = (p.netloc or "").lower()
    if "stockroanoke" in host or "stockrva" in host:
        out.update(label="Stock restaurant", tag="stock", lob=LOB.hosp_restaurant)
    elif "firestationone" in host:
        out.update(label="Fire Station One hotel", tag="hotel", lob=LOB.hosp_hotel)
    for pat, label, tag, lob in PAGE_MAP:
        if re.search(pat, path, re.I):
            out.update(label=label, tag=tag, lob=lob)
            break
    else:
        if path == "/":
            out["label"] = "Home page"
    # Product / collection pages: say which one
    m = re.search(r"/(?:products?|collections?|shop)/([^/?#]+)", path, re.I)
    if m:
        slug = m.group(1).replace("-", " ").replace("_", " ").strip()
        out["detail"] = slug.title()
        out["label"] = f"{out['label']}: {out['detail']}"
    return out


# ---------------------------------------------------------------------------
# Transcript storage: Activity.meta["messages"] is the source of truth; body is rendered from it.
# ---------------------------------------------------------------------------
def _fmt_time(at: datetime | None) -> str:
    from zoneinfo import ZoneInfo
    at = at or utcnow()
    return at.astimezone(ZoneInfo(settings.timezone)).strftime("%-I:%M %p")


def render_transcript(messages: list[dict]) -> str:
    lines = []
    for m in messages:
        try:
            at = datetime.fromisoformat(m["at"])
        except (KeyError, ValueError):
            at = None
        lines.append(f"[{m.get('who') or ('Visitor' if m.get('side') == 'visitor' else 'Txtur')} {_fmt_time(at)}] {m.get('text', '')}")
    return "\n".join(lines)[-6000:]


def append_message(activity: Activity, *, who: str, side: str, text: str, at: datetime | None = None,
                   cw_message_id: str | int | None = None) -> bool:
    """Append one message to the transcript. Returns False if that Chatwoot message is already there."""
    meta = dict(activity.meta or {})
    msgs = list(meta.get("messages") or [])
    if cw_message_id is not None and any(str(m.get("id")) == str(cw_message_id) for m in msgs):
        return False
    msgs.append({"id": str(cw_message_id) if cw_message_id is not None else None, "who": who, "side": side,
                 "text": (text or "").strip()[:2000], "at": (at or utcnow()).isoformat()})
    meta["messages"] = msgs[-200:]
    activity.meta = meta
    activity.body = render_transcript(meta["messages"])
    activity.occurred_at = utcnow()
    return True


# ---------------------------------------------------------------------------
# Contacts: who is this chatter?
# ---------------------------------------------------------------------------
def is_placeholder(c: Contact | None) -> bool:
    return bool(c) and PLACEHOLDER_TAG in (c.tags or [])


def contact_by_chatwoot_id(db: Session, cw_id: str | int | None) -> Contact | None:
    if not cw_id:
        return None
    return db.query(Contact).filter(Contact.chatwoot_contact_id == str(cw_id)).order_by(Contact.id).first()


def _clean_name(name: str | None) -> tuple[str, str]:
    name = (name or "").strip()
    first, _, last = name.partition(" ")
    # Chatwoot auto-names anonymous visitors ("Visitor 123", "lazy-fox-42", or the email)
    if not name or "@" in first or first.lower().startswith(("unknown", "visitor", "guest")) or "-" in first and not last:
        return "", ""
    return first, last


def placeholder_contact(db: Session, *, cw_id: str, conv_id: str, source: str) -> Contact:
    """A Contact for someone who hasn't told us who they are yet. Name reads 'Web visitor · #<conv>'."""
    c = Contact(first_name="Web visitor", last_name=f"#{conv_id}" if conv_id else "", source=source,
                tags=[PLACEHOLDER_TAG], chatwoot_contact_id=cw_id)
    db.add(c)
    db.flush()
    return c


def merge_contacts(db: Session, src: Contact, dst: Contact) -> None:
    """Move everything from src (a placeholder) onto dst (the real person) and delete src."""
    if src.id == dst.id:
        return
    for model, col in ((Activity, Activity.contact_id), (Touchpoint, Touchpoint.contact_id), (Task, Task.contact_id),
                       (Deal, Deal.contact_id), (File, File.contact_id)):
        db.query(model).filter(col == src.id).update({"contact_id": dst.id}, synchronize_session=False)
    tags = set(dst.tags or []) | (set(src.tags or []) - {PLACEHOLDER_TAG})
    dst.tags = sorted(tags)
    if not dst.chatwoot_contact_id:
        dst.chatwoot_contact_id = src.chatwoot_contact_id
    if not dst.source:
        dst.source = src.source
    dst.last_touch_at = utcnow()
    db.delete(src)
    db.flush()


def identify_contact(db: Session, *, cw_id: str | None, email: str | None, phone: str | None, name: str | None,
                     conv_id: str, source: str) -> tuple[Contact, str]:
    """Find the Contact for a chat sender. Returns (contact, how) where how ∈ matched | created | placeholder | merged.
    Handles the moment an anonymous visitor types their email: the placeholder is merged into the real contact."""
    email, phone = norm_email(email), norm_phone(phone)
    first, last = _clean_name(name)
    by_cw = contact_by_chatwoot_id(db, cw_id)
    by_id = find_contact(db, email, phone) if (email or phone) else None

    if by_id is not None:
        if by_cw is not None and by_cw.id != by_id.id and is_placeholder(by_cw):
            merge_contacts(db, by_cw, by_id)
            how = "merged"
        else:
            how = "matched"
        c = by_id
        if cw_id and not c.chatwoot_contact_id:
            c.chatwoot_contact_id = str(cw_id)
    elif by_cw is not None:
        c, how = by_cw, "matched"
        if (email or phone) and is_placeholder(c):
            c.tags = sorted(set(c.tags or []) - {PLACEHOLDER_TAG})
            c.first_name, c.last_name = first, last
            how = "created"
    elif email or phone:
        c = Contact(first_name=first, last_name=last, email=email, phone=phone, source=source,
                    chatwoot_contact_id=str(cw_id) if cw_id else None)
        db.add(c)
        db.flush()
        how = "created"
    else:
        c, how = placeholder_contact(db, cw_id=str(cw_id or ""), conv_id=conv_id, source=source), "placeholder"

    if not c.first_name and first:
        c.first_name, c.last_name = first, last
    if email and not c.email:
        c.email = email
    elif email and c.email != email and not c.email_alt:
        c.email_alt = email
    if phone and not c.phone:
        c.phone = phone
    elif phone and c.phone != phone and not c.phone_alt:
        c.phone_alt = phone
    c.last_touch_at = utcnow()
    return c, how


def add_tags(c: Contact, *tags: str) -> None:
    s = set(c.tags or [])
    s.update(t for t in tags if t)
    c.tags = sorted(s)


# ---------------------------------------------------------------------------
# Follow-up ownership
# ---------------------------------------------------------------------------
def user_by_email(db: Session, email: str | None) -> User | None:
    if not email:
        return None
    return db.query(User).filter(User.email == email.lower(), User.active.is_(True)).first()


def pick_owner(db: Session, *, labels: list[str], assignee_email: str | None = None) -> User | None:
    """trade/commercial → the configured trade owner; otherwise the Chatwoot assignee if they're a CRM user;
    otherwise round-robin (fewest open chat tasks) across the pitch roster."""
    if any(l in ("trade", "commercial") for l in labels):
        u = user_by_email(db, settings.chat_trade_owner_email)
        if u:
            return u
    u = user_by_email(db, assignee_email)
    if u:
        return u
    roster = db.query(User).filter(User.active.is_(True), User.on_pitch_roster.is_(True)).order_by(User.id).all()
    if not roster:
        return None
    counts = {r.id: 0 for r in roster}
    for owner_id, in db.query(Task.owner_id).filter(Task.source == "chat", Task.done_at.is_(None)):
        if owner_id in counts:
            counts[owner_id] += 1
    return min(roster, key=lambda r: (counts[r.id], r.id))


def chat_task(db: Session, *, contact: Contact, conv_id: str, title: str, body: str | None, owner: User | None,
              due_at: datetime | None = None) -> Task | None:
    """One follow-up task per conversation; returns None if it already exists."""
    key = f"chat:{conv_id}"
    if db.query(Task.id).filter(Task.cadence_key == key).first():
        return None
    from .deals import end_of_today
    t = Task(title=title[:255], body=body, contact_id=contact.id, owner_id=owner.id if owner else None,
             due_at=due_at or end_of_today(), source="chat", cadence_key=key)
    db.add(t)
    return t


def retail_sale_pipeline(db: Session) -> Pipeline | None:
    return db.query(Pipeline).filter(Pipeline.key == "retail_sale", Pipeline.active.is_(True)).first()


# ---------------------------------------------------------------------------
# Talking back to Chatwoot
# ---------------------------------------------------------------------------
class Chatwoot:
    def __init__(self):
        self.base = (settings.chatwoot_base_url or "").rstrip("/")
        self.token = settings.chatwoot_api_token
        self.account = settings.chatwoot_account_id

    @property
    def enabled(self) -> bool:
        return bool(self.base and self.token)

    def conversation_url(self, conv_id: str | int) -> str | None:
        return f"{self.base}/app/accounts/{self.account}/conversations/{conv_id}" if self.base and conv_id else None

    def contact_url(self, cw_id: str | int) -> str | None:
        return f"{self.base}/app/accounts/{self.account}/contacts/{cw_id}" if self.base and cw_id else None

    def _client(self) -> httpx.Client:
        return httpx.Client(base_url=f"{self.base}/api/v1/accounts/{self.account}",
                            headers={"api_access_token": self.token}, timeout=15)

    def private_note(self, conv_id: str | int, text: str) -> bool:
        if not self.enabled:
            return False
        try:
            with self._client() as c:
                r = c.post(f"/conversations/{conv_id}/messages",
                           json={"content": text, "message_type": "outgoing", "private": True})
                r.raise_for_status()
            return True
        except httpx.HTTPError as e:
            log.warning("chatwoot private note failed conv=%s: %s", conv_id, e)
            return False

    def add_labels(self, conv_id: str | int, labels: list[str]) -> bool:
        """Chatwoot's labels endpoint replaces the set, so read first and add."""
        if not self.enabled or not labels:
            return False
        try:
            with self._client() as c:
                cur = c.get(f"/conversations/{conv_id}/labels")
                have = set((cur.json().get("payload") or [])) if cur.is_success else set()
                r = c.post(f"/conversations/{conv_id}/labels", json={"labels": sorted(have | set(labels))})
                r.raise_for_status()
            return True
        except httpx.HTTPError as e:
            log.warning("chatwoot labels failed conv=%s: %s", conv_id, e)
            return False

    def get_conversation(self, conv_id: str | int) -> dict | None:
        if not self.enabled:
            return None
        try:
            with self._client() as c:
                r = c.get(f"/conversations/{conv_id}")
                return r.json() if r.is_success else None
        except httpx.HTTPError:
            return None


def context_note(contact: Contact, page: dict | None = None) -> str | None:
    """The private note an agent sees when a known customer starts chatting. None if there's nothing worth saying."""
    bits: list[str] = []
    if is_placeholder(contact):
        return None
    if contact.is_furniture_customer or (contact.order_count or 0) > 0:
        spend = float(contact.spend_retail_calc or contact.spend_retail or 0)
        s = f"Furniture customer · {contact.order_count or 0} order{'s' if (contact.order_count or 0) != 1 else ''}"
        if spend:
            s += f" (${spend:,.0f})"
        if contact.last_order_at:
            s += f", last {contact.last_order_at.strftime('%b %Y')}"
        bits.append(s)
    if contact.is_restaurant_guest:
        bits.append("Stock guest")
    if contact.is_hotel_guest:
        bits.append("Fire Station One guest")
    if contact.contact_type:
        bits.append(contact.contact_type_label)
    if contact.owner:
        bits.append(f"Txtur contact: {contact.owner.display_name}")
    open_deals = [d for d in (contact.deals or []) if d.is_open]
    for d in open_deals[:3]:
        bits.append(f"Open: {d.pipeline.name} · {d.stage.name} ({d.owner.display_name if d.owner else 'unassigned'})")
    tags = [t for t in (contact.tags or []) if t in ("trade", "commercial")]
    if tags:
        bits.append("Tagged " + ", ".join(tags))
    if not bits:
        return None
    link = f"{settings.base_url.rstrip('/')}/contacts/{contact.id}"
    head = f"CRM: {contact.full_name}"
    if page and page.get("label") and page["label"] != "Website":
        head += f" · chatting from {page['label']}"
    return head + "\n" + "\n".join(f"• {b}" for b in bits) + f"\n{link}"
