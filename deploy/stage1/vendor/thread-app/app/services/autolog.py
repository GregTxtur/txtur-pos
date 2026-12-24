"""Email auto-logging.

Every 15 minutes, for each active user with `autolog_email` on and a stored Graph token: read Inbox + Sent Items
since that user's watermark, and for every message where a non-Txtur participant matches a CRM contact, log an
"email" Activity on that contact (subject + preview + Outlook link + attachment index; never the body).

Skips: internal-only mail, bulk/automated senders, drafts, mail the user filed into a "Private" folder.
Dedupes by internetMessageId per contact. Attaches to a deal when the contact has exactly one open deal, or when
the subject/preview names an order number the CRM knows.
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from ..config import settings
from ..models import Activity, Contact, Deal, IntegrationState, Order, User, utcnow
from . import graph
from .contacts import norm_email

log = logging.getLogger(__name__)

STATE_KEY = "autolog_email"
USER_KEY = "autolog_email:{uid}"

BULK_LOCALPARTS = re.compile(
    r"^(no[-_.]?reply|do[-_.]?not[-_.]?reply|noreply|notifications?|newsletter|news|marketing|mailer[-_.]?daemon|"
    r"postmaster|bounce|alerts?|updates?|info|support|billing|receipts?|orders?|hello|team|digest|"
    r"calendar[-_.]?notification|invitations?)(\+.*)?$", re.I)
BULK_DOMAINS = {"shopify.com", "toasttab.com", "opentable.com", "airtable.com", "microsoft.com", "linkedin.com",
                "facebook.com", "facebookmail.com", "instagram.com", "google.com", "docusign.net", "amazonses.com",
                "sendgrid.net", "mailchimp.com", "mailchimpapp.net", "hubspot.com", "hubspotemail.net", "zoom.us",
                "calendly.com", "intuit.com", "quickbooks.com", "stripe.com", "paypal.com", "squareup.com"}
BULK_SUBJECT = re.compile(r"\b(unsubscribe|newsletter|your (order|receipt|invoice|statement)|out of office|"
                          r"automatic reply|undeliverable|delivery (status|failure)|accepted:|declined:|tentative:)\b", re.I)
ORDER_RE = re.compile(r"#\s?(\d{4,6})\b")


def internal_domains() -> set[str]:
    return {d.strip().lower() for d in settings.autolog_internal_domains.split(",") if d.strip()}


def _addr(p: dict | None) -> str | None:
    return norm_email(((p or {}).get("emailAddress") or {}).get("address"))


def participants(m: dict) -> tuple[str | None, list[str]]:
    """(sender, all other addresses) normalized."""
    sender = _addr(m.get("from")) or _addr(m.get("sender"))
    others = [_addr(r) for r in (m.get("toRecipients") or []) + (m.get("ccRecipients") or [])]
    return sender, [a for a in others if a]


def is_bulk(sender: str | None, subject: str, preview: str) -> bool:
    if sender:
        local, _, dom = sender.partition("@")
        if BULK_LOCALPARTS.match(local) or dom in BULK_DOMAINS or any(dom.endswith("." + d) for d in BULK_DOMAINS):
            return True
    if BULK_SUBJECT.search(subject or ""):
        return True
    if "unsubscribe" in (preview or "").lower():
        return True
    return False


def blocklist(db: Session) -> set[str]:
    st = db.get(IntegrationState, STATE_KEY)
    stats = (st.stats if st else None) or {}
    return {norm_email(x) for x in (stats.get("blocklist") or []) if norm_email(x)}


def _state(db: Session, key: str) -> IntegrationState:
    st = db.get(IntegrationState, key)
    if not st:
        st = IntegrationState(key=key, stats={})
        db.add(st)
        db.flush()
    return st


def pick_deal(db: Session, contact: Contact, text: str) -> int | None:
    m = ORDER_RE.search(text or "")
    if m:
        o = db.query(Order).filter(Order.order_number == m.group(1)).first()
        if o and o.deal_id:
            return o.deal_id
    open_deals = [d for d in contact.deals if d.is_open and d.pipeline.kind != "pitch"]
    if len(open_deals) == 1:
        return open_deals[0].id
    return None


def match_contacts(db: Session, addresses: list[str]) -> list[Contact]:
    if not addresses:
        return []
    rows = db.query(Contact).filter((Contact.email.in_(addresses)) | (Contact.email_alt.in_(addresses))).all()
    seen, out = set(), []
    for c in rows:
        if c.id not in seen:
            seen.add(c.id)
            out.append(c)
    return out


def log_message(db: Session, user: User, m: dict, *, direction: str, blocked: set[str]) -> int:
    """Log one Graph message against every matching contact. Returns number of activities created."""
    if m.get("isDraft"):
        return 0
    sender, others = participants(m)
    internal = internal_domains()
    external = [a for a in [sender] + others if a and a.partition("@")[2] not in internal]
    if not external:
        return 0
    subject = (m.get("subject") or "(no subject)").strip()[:255]
    preview = (m.get("bodyPreview") or "").strip()[:400]
    if direction == "inbound" and is_bulk(sender, subject, preview):
        return 0
    if any(a in blocked for a in external):
        return 0
    contacts = match_contacts(db, external)
    if not contacts:
        return 0
    msg_key = m.get("internetMessageId") or m.get("id")
    when = m.get("receivedDateTime") or m.get("sentDateTime")
    occurred = datetime.fromisoformat(when.replace("Z", "+00:00")) if when else utcnow()
    attachments: list[dict] | None = None
    created = 0
    for c in contacts:
        dup = db.query(Activity.id).filter(Activity.contact_id == c.id, Activity.kind == "email",
                                           Activity.external_ref == msg_key).first()
        if dup:
            continue
        if attachments is None:
            attachments = []
            if m.get("hasAttachments"):
                try:
                    attachments = [a for a in graph.list_attachments(db, user, m["id"]) if not a["inline"]]
                except Exception as e:  # noqa: BLE001
                    log.info("attachments for %s: %s", m.get("id"), e)
        counterpart = sender if direction == "inbound" else ", ".join(a for a in others if a.partition("@")[2] not in internal)[:200]
        a = Activity(kind="email", contact_id=c.id, user_id=user.id, subject=subject, body=preview,
                     occurred_at=occurred, external_ref=msg_key, external_url=m.get("webLink"), direction=direction,
                     deal_id=pick_deal(db, c, f"{subject} {preview}"),
                     meta={"mailbox_user_id": user.id, "message_id": m["id"], "conversation_id": m.get("conversationId"),
                           "with": counterpart, "attachments": attachments, "auto": True})
        db.add(a)
        if c.last_touch_at is None or occurred > c.last_touch_at:
            c.last_touch_at = occurred
        created += 1
    return created


def sync_user(db: Session, user: User, *, lookback_days: int | None = None) -> dict:
    """Scan one user's mailbox from their watermark. Returns stats; raises GraphUnavailable on auth failure."""
    st = _state(db, USER_KEY.format(uid=user.id))
    st.last_run_at = utcnow()
    now = utcnow()
    since = datetime.fromisoformat(st.cursor) if st.cursor else now - timedelta(days=lookback_days or settings.autolog_lookback_days)
    since_iso = since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    blocked = blocklist(db)
    stats = {"scanned": 0, "logged": 0}
    skip_folders = graph.folder_ids_by_name(db, user, settings.autolog_skip_folders.split(","))
    newest = since
    for folder, direction in (("inbox", "inbound"), ("sentitems", "outbound")):
        msgs = graph.messages_since(db, user, folder, since_iso)
        for m in msgs:
            stats["scanned"] += 1
            if m.get("parentFolderId") in skip_folders:
                continue
            try:
                stats["logged"] += log_message(db, user, m, direction=direction, blocked=blocked)
            except Exception as e:  # noqa: BLE001
                db.rollback()
                log.warning("autolog %s msg %s: %s", user.email, m.get("id"), e)
                continue
            when = m.get("receivedDateTime") or m.get("sentDateTime")
            if when:
                t = datetime.fromisoformat(when.replace("Z", "+00:00"))
                if t > newest:
                    newest = t
        db.commit()
    # Watermark: newest message seen, minus a small overlap (dedupe handles repeats); if nothing new, move to now-2min.
    st = _state(db, USER_KEY.format(uid=user.id))
    st.cursor = (min(newest, now) - timedelta(minutes=2)).isoformat() if stats["scanned"] else (now - timedelta(minutes=2)).isoformat()
    st.last_success_at = now
    st.last_error = None
    st.stats = {**(st.stats or {}), **stats, "user": user.display_name}
    db.commit()
    return stats


def sync_all(db: Session) -> dict:
    """Run every eligible user; one user's failure never blocks another."""
    if not settings.autolog_enabled:
        return {}
    users = db.query(User).filter(User.active.is_(True), User.autolog_email.is_(True),
                                  User.graph_refresh_token.isnot(None)).all()
    total = {"users": 0, "scanned": 0, "logged": 0, "needs_signin": 0}
    for u in users:
        try:
            s = sync_user(db, u)
            total["users"] += 1
            total["scanned"] += s["scanned"]
            total["logged"] += s["logged"]
        except graph.GraphUnavailable as e:
            db.rollback()
            st = _state(db, USER_KEY.format(uid=u.id))
            st.last_error = str(e)
            st.stats = {**(st.stats or {}), "user": u.display_name}
            db.commit()
            total["needs_signin"] += 1
            log.info("autolog %s: %s", u.email, e)
        except Exception as e:  # noqa: BLE001
            db.rollback()
            st = _state(db, USER_KEY.format(uid=u.id))
            st.last_error = f"{type(e).__name__}: {e}"[:500]
            db.commit()
            log.warning("autolog %s failed: %s", u.email, e)
    st = _state(db, STATE_KEY)
    st.last_run_at = utcnow()
    st.last_success_at = utcnow()
    st.stats = {**(st.stats or {}), **{k: v for k, v in total.items()}}
    db.commit()
    return total


def user_states(db: Session) -> dict[int, IntegrationState]:
    rows = db.query(IntegrationState).filter(IntegrationState.key.like("autolog_email:%")).all()
    return {int(r.key.split(":")[1]): r for r in rows}
