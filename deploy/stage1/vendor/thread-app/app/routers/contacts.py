from __future__ import annotations

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from ..db import get_db
from ..deps import current_user, require_role
from ..models import CONTACT_TYPES, PHONE_LABELS, RELATIONSHIP_DISPLAY, RELATIONSHIP_LABELS, Account, Contact, Pipeline, User, utcnow
from ..services import graph
from ..services.contact_timeline import email_event, is_mail_record
from ..services.files import files_for_contact
from ..services.contact_forms import apply_account_link, apply_business, apply_phones, apply_profile
import json

from ..services.contacts import find_contact, fmt_phone, norm_email, norm_phone
from ..services.deals import create_deal, log_activity
from ..templating import templates

router = APIRouter(prefix="/contacts")

LEAD_SOURCES = ["Walk-in", "Restaurant guest", "Hotel guest", "Word of mouth", "Referral", "Instagram", "Facebook",
                "Google search", "Website chat", "Web form", "Phone", "Advertising", "Mail list", "Designer", "Other"]


SORTS = {
    "recent": (Contact.last_touch_at.desc().nullslast(), Contact.id.desc()),
    "name": (Contact.last_name.asc(), Contact.first_name.asc()),
    "spend": (Contact.spend_retail_calc.desc().nullslast(), Contact.spend_retail.desc().nullslast()),
    "orders": (Contact.order_count.desc(), Contact.last_order_at.desc().nullslast()),
    "created": (Contact.created_at.desc(),),
}


@router.get("", name="contacts")
def list_contacts(request: Request, q: str = "", flag: str = "", ctype: str = "", owner: str = "", sort: str = "recent",
                  page: int = 1, user: User = Depends(current_user), db: Session = Depends(get_db)):
    per = 50
    query = db.query(Contact).options(joinedload(Contact.owner), joinedload(Contact.account))
    if q.strip():
        like = f"%{q.strip()}%"
        digits = "".join(ch for ch in q if ch.isdigit())
        conds = [Contact.first_name.ilike(like), Contact.last_name.ilike(like), Contact.email.ilike(like),
                 (Contact.first_name + " " + Contact.last_name).ilike(like), Contact.city.ilike(like)]
        if len(digits) >= 4:
            conds.append(Contact.phone.like(f"%{digits}%"))
        query = query.outerjoin(Account, Contact.account_id == Account.id)
        conds.append(Account.name.ilike(like))
        query = query.filter(or_(*conds))
    if flag == "furniture":
        query = query.filter(Contact.is_furniture_customer.is_(True))
    elif flag == "restaurant":
        query = query.filter(Contact.is_restaurant_guest.is_(True))
    elif flag == "hotel":
        query = query.filter(Contact.is_hotel_guest.is_(True))
    elif flag == "business":
        query = query.filter(Contact.record_kind == "business")
    elif flag == "mine":
        query = query.filter(or_(Contact.owner_id == user.id, Contact.owner2_id == user.id))
    if ctype:
        query = query.filter(Contact.contact_type == ctype)
    if owner.isdigit():
        query = query.filter(or_(Contact.owner_id == int(owner), Contact.owner2_id == int(owner)))
    total = query.count()
    order = SORTS.get(sort, SORTS["recent"])
    rows = query.order_by(*order).offset((page - 1) * per).limit(per).all()
    users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
    ctx = {"user": user, "contacts": rows, "q": q, "flag": flag, "ctype": ctype, "owner": owner, "sort": sort,
           "page": page, "per": per, "total": total, "has_more": page * per < total, "users": users,
           "contact_types": CONTACT_TYPES}
    tpl = "partials/contact_table.html" if request.headers.get("HX-Request") else "contacts.html"
    return templates.TemplateResponse(request, tpl, ctx)


@router.get("/new", name="contact_new")
def new_contact(request: Request, user: User = Depends(require_role("sales", "marketing", "ops")),
                db: Session = Depends(get_db)):
    pipelines = db.query(Pipeline).filter(Pipeline.kind == "sale", Pipeline.active.is_(True)).order_by(Pipeline.sort_order).all()
    users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
    prefill: dict = {}
    acct_q = request.query_params.get("account")
    if acct_q and acct_q.isdigit():
        a = db.get(Account, int(acct_q))
        if a:
            prefill = {"account_id": a.id, "account_name": a.name, "record_kind": "business" if a.is_company else "personal",
                       "address1": a.address1, "city": a.city, "state": a.state, "postal_code": a.postal_code,
                       "owner_id": a.owner_id}
    return templates.TemplateResponse(request, "contact_form.html", {
        "user": user, "contact": None, "sources": LEAD_SOURCES, "pipelines": pipelines, "users": users,
        "contact_types": CONTACT_TYPES, "phone_labels": PHONE_LABELS, "form": prefill,
        "phones_json": "[]", "primary_idx": 0})


@router.post("/new", name="contact_create")
async def create_contact(request: Request, user: User = Depends(require_role("sales", "marketing", "ops")),
                         db: Session = Depends(get_db)):
    form = await request.form()
    first_name, last_name = (form.get("first_name") or "").strip(), (form.get("last_name") or "").strip()
    e = norm_email(form.get("email"))
    phones = [norm_phone(x) for x in form.getlist("phone_number") if norm_phone(x)]
    if not (first_name or last_name or e or phones):
        raise HTTPException(400, "Need at least a name, email or phone.")
    dup = find_contact(db, e, phones[0] if phones else None)
    if dup and form.get("force") != "true":
        pipelines = db.query(Pipeline).filter(Pipeline.kind == "sale", Pipeline.active.is_(True)).all()
        users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
        return templates.TemplateResponse(request, "contact_form.html", {
            "user": user, "contact": None, "sources": LEAD_SOURCES, "pipelines": pipelines, "users": users,
            "contact_types": CONTACT_TYPES, "phone_labels": PHONE_LABELS, "dup": dup, "form": form,
            "phones_json": json.dumps([{"number": n, "label": (form.getlist("phone_label")[i] if i < len(form.getlist("phone_label")) else "Mobile")}
                                       for i, n in enumerate(form.getlist("phone_number")) if n.strip()]),
            "primary_idx": int(form.get("phone_primary") or 0)})
    c = Contact(first_name=first_name, last_name=last_name, last_touch_at=utcnow())
    db.add(c)
    db.flush()
    apply_profile(db, c, form)
    if not c.owner_id:
        c.owner_id = user.id
    apply_phones(db, c, form)
    apply_account_link(db, c, form)
    apply_business(db, c, form)
    log_activity(db, kind="system", contact_id=c.id, user=user, subject="Contact created")
    open_deal_in = form.get("open_deal_in")
    if open_deal_in and open_deal_in.isdigit():
        pipe = db.get(Pipeline, int(open_deal_in))
        if pipe:
            d = create_deal(db, title=c.full_name, pipeline=pipe, contact_id=c.id, owner=user, origin_type="lead_source",
                            origin_ref=c.source, account_id=c.account_id, actor=user)
            db.commit()
            return RedirectResponse(request.url_for("deal", deal_id=d.id), status_code=303)
    db.commit()
    return RedirectResponse(request.url_for("contact", contact_id=c.id), status_code=303)


@router.get("/{contact_id}", name="contact")
def contact_detail(request: Request, contact_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    c = db.get(Contact, contact_id)
    if not c:
        raise HTTPException(404)
    pipelines = db.query(Pipeline).filter(Pipeline.kind == "sale", Pipeline.active.is_(True)).order_by(Pipeline.sort_order).all()
    timeline = [("touchpoint", t.occurred_at, t, None) for t in c.touchpoints]
    timeline.extend(("task", tk.done_at, tk, None) for tk in c.tasks if tk.done_at)
    for activity in c.activities:
        if not is_mail_record(activity):
            timeline.append(("activity", activity.occurred_at, activity, None))
        elif event := email_event(activity, c):
            timeline.append(("ledger_email", activity.occurred_at, activity, event))
    timeline.sort(key=lambda entry: entry[1], reverse=True)
    open_tasks = [t for t in c.tasks if not t.done_at]
    open_tasks.sort(key=lambda t: (t.due_at is None, t.due_at))
    users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
    return templates.TemplateResponse(request, "contact.html", {
        "user": user, "c": c, "timeline": timeline, "open_tasks": open_tasks, "pipelines": pipelines,
        "contact_files": files_for_contact(c),
        "sources": LEAD_SOURCES, "users": users, "contact_types": CONTACT_TYPES, "phone_labels": PHONE_LABELS,
        "relationship_labels": RELATIONSHIP_LABELS, "relationship_display": RELATIONSHIP_DISPLAY,
        "phones_json": json.dumps([{"number": fmt_phone(ph.number), "label": ph.label} for ph in c.phones]
                                  or ([{"number": fmt_phone(c.phone), "label": "Mobile"}] if c.phone else [])),
        "primary_idx": next((i for i, ph in enumerate(c.phones) if ph.is_primary), 0)})


@router.post("/{contact_id}", name="contact_update")
async def contact_update(request: Request, contact_id: int,
                         user: User = Depends(require_role("sales", "marketing", "ops")), db: Session = Depends(get_db)):
    c = db.get(Contact, contact_id)
    if not c:
        raise HTTPException(404)
    form = await request.form()
    apply_profile(db, c, form)
    apply_phones(db, c, form)
    apply_account_link(db, c, form)
    apply_business(db, c, form)
    db.commit()
    return RedirectResponse(request.url_for("contact", contact_id=c.id), status_code=303)


@router.post("/{contact_id}/note", name="contact_note")
def add_note(request: Request, contact_id: int, kind: str = Form("note"), body: str = Form(...),
             deal_id: int | None = Form(None), user: User = Depends(require_role("sales", "marketing", "ops")),
             db: Session = Depends(get_db)):
    c = db.get(Contact, contact_id)
    if not c:
        raise HTTPException(404)
    if kind not in ("note", "call", "meeting", "email"):
        kind = "note"
    a = log_activity(db, kind=kind, contact_id=c.id, deal_id=deal_id, user=user, body=body.strip())
    c.last_touch_at = utcnow()
    db.commit()
    db.refresh(a)
    return templates.TemplateResponse(request, "partials/timeline_item.html", {"user": user, "kind": "activity", "item": a})


@router.post("/{contact_id}/deal", name="contact_new_deal")
def new_deal_for_contact(request: Request, contact_id: int, pipeline_id: int = Form(...), title: str = Form(""),
                         user: User = Depends(require_role("sales", "ops")), db: Session = Depends(get_db)):
    c = db.get(Contact, contact_id)
    pipe = db.get(Pipeline, pipeline_id)
    if not c or not pipe:
        raise HTTPException(404)
    d = create_deal(db, title=title.strip() or (c.account.name if c.account and not c.account.is_company else c.full_name),
                    pipeline=pipe, contact_id=c.id, owner=user, origin_type="lead_source", origin_ref=c.source,
                    account_id=c.account_id, actor=user)
    db.commit()
    return RedirectResponse(request.url_for("deal", deal_id=d.id), status_code=303)


# ---- Outlook: log an email to this contact ----

@router.get("/{contact_id}/emails", name="contact_emails")
def contact_emails(request: Request, contact_id: int, user: User = Depends(require_role("sales", "marketing", "ops")),
                   db: Session = Depends(get_db)):
    c = db.get(Contact, contact_id)
    if not c:
        raise HTTPException(404)
    try:
        msgs = graph.recent_messages_with(db, user, [c.email, c.email_alt])
        err = None
    except graph.GraphUnavailable as e:
        msgs, err = [], str(e)
    logged = {a.external_ref for a in c.activities if a.kind == "email" and a.external_ref}
    return templates.TemplateResponse(request, "partials/email_picker.html", {"user": user, "c": c, "msgs": msgs,
                                                                              "err": err, "logged": logged})


@router.post("/{contact_id}/emails/log", name="contact_log_email")
def log_email(request: Request, contact_id: int, message_id: str = Form(...), deal_id: int | None = Form(None),
              user: User = Depends(require_role("sales", "marketing", "ops")), db: Session = Depends(get_db)):
    c = db.get(Contact, contact_id)
    if not c:
        raise HTTPException(404)
    if any(a.external_ref == message_id for a in c.activities):
        return templates.TemplateResponse(request, "partials/flash.html", {"msg": "Already logged."})
    try:
        m = graph.get_message(db, user, message_id)
    except Exception:  # noqa: BLE001
        raise HTTPException(400, "Couldn't read that message from Outlook.")
    frm = (m.get("from") or {}).get("emailAddress", {}).get("address", "")
    when = m.get("receivedDateTime") or m.get("sentDateTime")
    from datetime import datetime
    occurred = datetime.fromisoformat(when.replace("Z", "+00:00")) if when else utcnow()
    a = log_activity(db, kind="email", contact_id=c.id, deal_id=deal_id, user=user,
                     subject=m.get("subject") or "(no subject)", body=(m.get("bodyPreview") or "").strip(),
                     external_ref=message_id, external_url=m.get("webLink"))
    a.occurred_at = occurred
    a.body = f"From: {frm}\n\n{a.body}"
    c.last_touch_at = max(c.last_touch_at or occurred, occurred)
    db.commit()
    db.refresh(a)
    return templates.TemplateResponse(request, "partials/timeline_item.html", {"user": user, "kind": "activity", "item": a})
