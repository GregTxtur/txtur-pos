"""Inbound webhooks. Chatwoot (Release A): conversations become chat Activities on a Contact."""
from __future__ import annotations

import hmac
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from ..config import settings
from ..db import SessionLocal
from ..models import Activity, LOB, Touchpoint, utcnow
from ..services.website_alerts import notify_richmond_event
from ..services import chat
from ..services.contacts import find_or_create_contact
from ..services.deals import log_activity

log = logging.getLogger(__name__)
router = APIRouter(prefix="/webhooks")
cw = chat.Chatwoot()


@router.post("/chatwoot")
async def chatwoot(request: Request, x_chatwoot_token: str | None = Header(None), token: str | None = None):
    """Configure in Chatwoot: Settings → Integrations → Webhooks → URL https://txturtools.com/crm/webhooks/chatwoot?token=…
    Events: conversation_created, message_created, conversation_status_changed, contact_updated.

    What happens:
      conversation_created  → Contact (matched by Chatwoot id / email / phone, else a 'Web visitor' placeholder),
                              a chat Activity (transcript) + Touchpoint tagged with the page they chatted from,
                              and a private note into Chatwoot when the visitor is a known customer.
      message_created       → appended to the transcript (visitor AND agent; private notes skipped).
      contact_updated       → the moment an anonymous visitor types their email: placeholder → real contact (or merged).
      conversation_status_changed (resolved) → transcript closed; a follow-up Task if the agent labelled the chat.
    """
    supplied = token or x_chatwoot_token or ""
    if settings.chatwoot_webhook_secret and not hmac.compare_digest(supplied, settings.chatwoot_webhook_secret):
        raise HTTPException(401)
    payload = await request.json()
    event = payload.get("event") or ""
    if event in ("contact_updated", "contact_created"):
        return _chatwoot_contact_event(payload)
    if event == "message_created":
        return _chatwoot_message(payload)
    if event in ("conversation_status_changed", "conversation_resolved", "conversation_opened"):
        return _chatwoot_status(payload)
    if event in ("conversation_created", "conversation_updated"):
        return _chatwoot_conversation(payload)
    return JSONResponse({"ok": True, "ignored": event})


def _conv_bits(payload: dict) -> dict:
    """Pull the fields we care about out of either a conversation payload or a message payload."""
    conv = payload.get("conversation") if payload.get("event") == "message_created" else payload
    conv = conv or {}
    meta = conv.get("meta") or {}
    sender = meta.get("sender") or {}
    if payload.get("event") == "message_created" and (payload.get("sender") or {}).get("type", "contact") == "contact":
        sender = payload.get("sender") or sender
    inbox = (conv.get("inbox") or {}).get("name") or (payload.get("inbox") or {}).get("name") or "Txtur"
    conv_id = str(conv.get("id") or payload.get("conversation_id") or payload.get("id") or "")
    attrs = conv.get("additional_attributes") or {}
    referer = attrs.get("referer") or ""          # Chatwoot: additional_attributes.referer = page the widget was opened on
    assignee = meta.get("assignee") or {}
    return {"conv": conv, "sender": sender, "inbox": inbox, "conv_id": conv_id, "referer": referer,
            "labels": [l for l in (conv.get("labels") or []) if isinstance(l, str)],
            "assignee_email": assignee.get("email"), "status": conv.get("status"),
            "cw_contact_id": str(sender.get("id") or "") or None}


def _lob_for(inbox: str, page: dict):
    if "stock" in inbox.lower():
        return LOB.hosp_restaurant
    if "fire" in inbox.lower() or "hotel" in inbox.lower():
        return LOB.hosp_hotel
    return page["lob"]


def _ensure_chat(db, bits: dict, *, first_text: str = "", first_at=None, first_msg_id=None) -> tuple:
    """Find-or-create the Contact, the transcript Activity and the Touchpoint for a conversation.
    Returns (contact, activity, how, page)."""
    sender, inbox, conv_id = bits["sender"], bits["inbox"], bits["conv_id"]
    page = chat.classify_page(bits["referer"])
    contact, how = chat.identify_contact(db, cw_id=bits["cw_contact_id"], email=sender.get("email"),
                                         phone=sender.get("phone_number"), name=sender.get("name"),
                                         conv_id=conv_id, source=f"Web chat ({inbox})")
    if not chat.is_placeholder(contact):
        chat.add_tags(contact, page["tag"])
    lob = _lob_for(inbox, page)
    if lob == LOB.hosp_restaurant:
        contact.is_restaurant_guest = True
    elif lob == LOB.hosp_hotel:
        contact.is_hotel_guest = True
    ref = f"chatwoot:{conv_id}"
    act = db.query(Activity).filter(Activity.external_ref == ref).first()
    if act is None:
        subject = f"Chat from {page['label']}" if page["label"] != "Website" else f"Chat via {inbox}"
        act = log_activity(db, kind="chat", contact_id=contact.id, subject=subject, body="",
                           external_ref=ref, external_url=cw.conversation_url(conv_id))
        act.meta = {"messages": [], "page": page["url"], "page_label": page["label"], "inbox": inbox, "status": "open"}
        if first_text:
            chat.append_message(act, who=" ".join(chat._clean_name(sender.get("name"))).strip() or "Visitor", side="visitor", text=first_text,
                                at=first_at, cw_message_id=first_msg_id)
    elif act.contact_id != contact.id:
        act.contact_id = contact.id
    if conv_id and not db.query(Touchpoint.id).filter(Touchpoint.system == "chatwoot",
                                                      Touchpoint.external_id == conv_id).first():
        db.add(Touchpoint(contact_id=contact.id, lob=lob, system="chatwoot", kind="chat", occurred_at=utcnow(),
                          location=page["label"][:100], status="open", external_id=conv_id,
                          raw={"page": page["url"], "path": page["path"], "inbox": inbox}))
    contact.last_touch_at = utcnow()
    return contact, act, how, page


def _first_message(conv: dict) -> tuple[str, object, object]:
    msgs = conv.get("messages") or []
    for m in msgs:
        if m.get("message_type") in ("incoming", 0) and not m.get("private"):
            return m.get("content") or "", _ts(m.get("created_at")), m.get("id")
    return "", None, None


def _ts(v):
    if isinstance(v, (int, float)):
        return datetime.fromtimestamp(v, tz=timezone.utc)
    if isinstance(v, str):
        try:
            return datetime.fromisoformat(v.replace("Z", "+00:00"))
        except ValueError:
            return None
    return None


def _chatwoot_conversation(payload: dict):
    bits = _conv_bits(payload)
    if not bits["conv_id"]:
        return JSONResponse({"ok": True, "ignored": "no conversation id"})
    text, at, mid = _first_message(bits["conv"])
    with SessionLocal() as db:
        contact, act, how, page = _ensure_chat(db, bits, first_text=text, first_at=at, first_msg_id=mid)
        db.commit()
        note = chat.context_note(contact, page) if how in ("matched", "merged") else None
        cid = contact.id
    if note and not (act.meta or {}).get("noted"):
        if cw.private_note(bits["conv_id"], note):
            with SessionLocal() as db:
                a = db.query(Activity).filter(Activity.external_ref == f"chatwoot:{bits['conv_id']}").first()
                if a:
                    a.meta = {**(a.meta or {}), "noted": True}
                    db.commit()
    return JSONResponse({"ok": True, "contact_id": cid, "how": how, "page": page["label"]})


def _chatwoot_message(payload: dict):
    if payload.get("private"):
        return JSONResponse({"ok": True, "ignored": "private note"})
    mtype = payload.get("message_type")
    if mtype not in ("incoming", "outgoing", 0, 1):
        return JSONResponse({"ok": True, "ignored": str(mtype)})
    text = (payload.get("content") or "").strip()
    if not text and not payload.get("attachments"):
        return JSONResponse({"ok": True, "ignored": "empty"})
    if not text:
        text = "[attachment: " + ", ".join(a.get("file_type") or "file" for a in payload["attachments"]) + "]"
    bits = _conv_bits(payload)
    if not bits["conv_id"]:
        return JSONResponse({"ok": True, "ignored": "no conversation id"})
    incoming = mtype in ("incoming", 0)
    sname = (payload.get("sender") or {}).get("name") or ""
    who = (" ".join(chat._clean_name(sname)).strip() or "Visitor") if incoming else (sname or "Txtur")
    with SessionLocal() as db:
        contact, act, how, page = _ensure_chat(db, bits)
        added = chat.append_message(act, who=who, side="visitor" if incoming else "agent",
                                    text=text, at=_ts(payload.get("created_at")), cw_message_id=payload.get("id"))
        db.commit()
        cid = contact.id
    return JSONResponse({"ok": True, "contact_id": cid, "appended": added})


def _chatwoot_status(payload: dict):
    bits = _conv_bits(payload)
    status = bits["status"] or ("resolved" if payload.get("event") == "conversation_resolved" else "open")
    if not bits["conv_id"]:
        return JSONResponse({"ok": True, "ignored": "no conversation id"})
    created_task = None
    with SessionLocal() as db:
        contact, act, how, page = _ensure_chat(db, bits)
        tp = db.query(Touchpoint).filter(Touchpoint.system == "chatwoot", Touchpoint.external_id == bits["conv_id"]).first()
        meta = dict(act.meta or {})
        meta["status"] = status
        if status == "resolved":
            meta["resolved_at"] = utcnow().isoformat()
            meta["message_count"] = len(meta.get("messages") or [])
            labels = [l for l in bits["labels"] if l in chat.CHAT_LABELS]
            meta["labels"] = bits["labels"]
            if tp:
                tp.status = "resolved"
                tp.raw = {**(tp.raw or {}), "messages": meta["message_count"], "labels": bits["labels"]}
            if labels and not chat.is_placeholder(contact):
                chat.add_tags(contact, *[chat.LABEL_TAGS[l] for l in labels])
                owner = chat.pick_owner(db, labels=labels, assignee_email=bits["assignee_email"])
                title = chat.LABEL_TITLES[labels[0]] + f": {contact.full_name}"
                body = f"Chatted from {page['label']}.\n\n" + (act.body or "")
                t = chat.chat_task(db, contact=contact, conv_id=bits["conv_id"], title=title, body=body[:4000], owner=owner)
                if t:
                    db.flush()
                    created_task = {"id": t.id, "owner": owner.display_name if owner else None}
                    log_activity(db, kind="system", contact_id=contact.id,
                                 subject=f"Chat labelled {', '.join(labels)} → task for {owner.display_name if owner else 'unassigned'}")
        else:
            if tp:
                tp.status = "open"
        act.meta = meta
        db.commit()
        cid = contact.id
    return JSONResponse({"ok": True, "contact_id": cid, "status": status, "task": created_task})


def _chatwoot_contact_event(payload: dict):
    """contact_updated / contact_created: the payload IS the contact. Fires when a visitor who already
    started chatting enters their email — the placeholder Contact becomes (or merges into) a real one."""
    email, phone = payload.get("email"), payload.get("phone_number")
    cw_id = str(payload.get("id") or "")
    if not (email or phone):
        return JSONResponse({"ok": True, "ignored": "anonymous"})
    with SessionLocal() as db:
        contact, how = chat.identify_contact(db, cw_id=cw_id, email=email, phone=phone, name=payload.get("name"),
                                             conv_id="", source="Web chat (Txtur)")
        page_label = None
        if how in ("created", "merged", "matched"):
            # the chatter's transcript activities now have a real name on them; tag the page they came from
            for a in db.query(Activity).filter(Activity.contact_id == contact.id, Activity.kind == "chat").all():
                tag = chat.classify_page((a.meta or {}).get("page"))["tag"]
                chat.add_tags(contact, tag)
                page_label = (a.meta or {}).get("page_label") or page_label
        db.commit()
        cid = contact.id
        note = chat.context_note(contact) if how in ("matched", "merged") else None
        convs = [a.external_ref.split(":", 1)[1] for a in contact.activities
                 if a.kind == "chat" and (a.external_ref or "").startswith("chatwoot:") and (a.meta or {}).get("status") != "resolved"
                 and not (a.meta or {}).get("noted")]
    if note:
        for conv_id in convs[:1]:
            if cw.private_note(conv_id, note):
                with SessionLocal() as db:
                    a = db.query(Activity).filter(Activity.external_ref == f"chatwoot:{conv_id}").first()
                    if a:
                        a.meta = {**(a.meta or {}), "noted": True}
                        db.commit()
    return JSONResponse({"ok": True, "contact_id": cid, "how": how})


# ---------------------------------------------------------------------------
# Website forms (txtur.com Gen 2). The static site POSTs here; no sign-in.
# ---------------------------------------------------------------------------

WEBSITE_FORMS = {
    "contact":    ("Website: Contact",    "Website inquiry",            LOB.b2c),
    "showroom":   ("Website: Showroom",   "Showroom visit request",     LOB.b2c),
    "trade":      ("Website: Trade",      "Trade program application",  LOB.b2b_direct),
    "commercial": ("Website: Commercial", "Commercial / B2B inquiry",   LOB.b2b_cm),
    "newsletter": ("Website: Newsletter", "Newsletter signup",          LOB.b2c),
    "events":     ("Website: Events", "Event inquiry", LOB.hosp_restaurant),
    "upcycle":    ("Website: Upcycle",    "Upcycle inquiry",            LOB.b2c),
}

_CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Website-Token",
    "Access-Control-Max-Age": "86400",
}


@router.options("/website")
async def website_preflight():
    return JSONResponse({}, headers=_CORS)


@router.post("/website")
async def website(request: Request, x_website_token: str | None = Header(None), token: str | None = None):
    """Lead intake for the website. Accepts JSON or form-encoded bodies with:
    form (contact|showroom|trade|commercial|newsletter|upcycle), name or first_name/last_name, email, phone,
    company, message, interest (free text, e.g. collection name), page (URL the form was on), consent (bool).
    Protected by WEBSITE_FORM_SECRET (header X-Website-Token or ?token=)."""
    supplied = token or x_website_token or ""
    secret = getattr(settings, "website_form_secret", "")
    if secret and not hmac.compare_digest(supplied, secret):
        raise HTTPException(401)
    ctype = request.headers.get("content-type", "")
    data = await request.json() if "json" in ctype else dict(await request.form())
    if (data.get("website") or data.get("_hp")) not in (None, ""):      # honeypot field filled → bot
        return JSONResponse({"ok": True}, headers=_CORS)
    form = str(data.get("form") or "contact").lower()
    source, subject, lob = WEBSITE_FORMS.get(form, WEBSITE_FORMS["contact"])
    name = str(data.get("name") or "").strip()
    first = str(data.get("first_name") or "").strip()
    last = str(data.get("last_name") or "").strip()
    if name and not (first or last):
        first, _, last = name.partition(" ")
    email, phone = data.get("email"), data.get("phone")
    if not (email or phone):
        raise HTTPException(422, "email or phone required")
    message = str(data.get("message") or "").strip()
    interest = str(data.get("interest") or "").strip()
    company = str(data.get("company") or "").strip()
    page = str(data.get("page") or "").strip()
    consent = str(data.get("consent") or "").lower() in ("1", "true", "yes", "on")
    with SessionLocal() as db:
        try:
            contact, created = find_or_create_contact(db, first_name=first, last_name=last, email=email, phone=phone,
                                                      source=source)
        except ValueError:
            raise HTTPException(422, "not enough to identify a contact")
        if form in ("trade", "commercial") and company and not contact.title:
            contact.record_kind = "business"
        if form == "newsletter" or consent:
            contact.email_consent = True
        tags = set(contact.tags or [])
        tags.add(f"web-{form}")
        if form == "trade":
            tags.add("trade")
        contact.tags = sorted(tags)
        body_lines = [l for l in (
            f"Company: {company}" if company else "",
            f"Interest: {interest}" if interest else "",
            f"Page: {page}" if page else "",
            "", message) if l is not None]
        body = "\n".join(body_lines).strip() or None
        log_activity(db, kind="note", contact_id=contact.id, subject=subject, body=body,
                     external_ref=f"website:{form}:{utcnow().isoformat()}", external_url=page or None)
        db.add(Touchpoint(contact_id=contact.id, lob=lob, system="website", kind="form", occurred_at=utcnow(),
                          location=form, raw={k: str(v)[:500] for k, v in data.items() if k not in ("website", "_hp")}))
        if form != "newsletter":
            from ..models import Task
            title = f"{subject}: {contact.first_name} {contact.last_name}".strip()
            if interest:
                title = f"{title} — {interest}"[:255]
            db.add(Task(title=title, body=body,
                        contact_id=contact.id, due_at=utcnow(), source="entry"))
        contact.last_touch_at = utcnow()
        db.commit()
        cid = contact.id
    if form == "events" and str(data.get("location") or "").strip().lower() == "richmond":
        notify_richmond_event(cid)
    log.info("website form=%s contact=%s created=%s", form, cid, created)
    return JSONResponse({"ok": True, "contact_id": cid, "created": created}, headers=_CORS)
