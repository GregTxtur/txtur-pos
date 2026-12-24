from __future__ import annotations

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from ..db import get_db
from ..deps import current_user, require_role
from ..models import (File, RELATIONSHIP_DISPLAY, RELATIONSHIP_LABELS, Account, Activity, Contact, ContactRelationship,
                      Deal, Order, User, utcnow)
from ..services.contacts import norm_email, norm_phone
from ..services.deals import log_activity
from ..templating import templates

router = APIRouter(prefix="/accounts")
EDIT_ROLES = ("sales", "marketing", "ops")


def household_name(contacts: list[Contact]) -> str:
    """'Lowe household' when surnames match, otherwise 'Lowe & Park household'."""
    lasts: list[str] = []
    for c in contacts:
        ln = (c.last_name or "").strip()
        if ln and ln not in lasts:
            lasts.append(ln)
    if not lasts:
        return "Household"
    return f"{' & '.join(lasts[:3])} household"


@router.get("", name="accounts")
def list_accounts(request: Request, q: str = "", kind: str = "", page: int = 1,
                  user: User = Depends(current_user), db: Session = Depends(get_db)):
    per = 50
    query = db.query(Account).options(joinedload(Account.contacts), joinedload(Account.owner))
    if q.strip():
        like = f"%{q.strip()}%"
        query = query.outerjoin(Contact, Contact.account_id == Account.id).filter(
            or_(Account.name.ilike(like), Account.city.ilike(like), Contact.last_name.ilike(like),
                Contact.first_name.ilike(like))).distinct()
    if kind in ("company", "household"):
        query = query.filter(Account.kind == kind)
    total = query.count()
    rows = query.order_by(Account.updated_at.desc()).offset((page - 1) * per).limit(per).all()
    return templates.TemplateResponse(request, "accounts.html", {
        "user": user, "accounts": rows, "q": q, "kind": kind, "page": page, "per": per, "total": total,
        "pages": ((total - 1) // per) + 1 if total else 1})


@router.get("/search", name="account_search")
def account_search(request: Request, q: str = "", kind: str = "", user: User = Depends(current_user),
                   db: Session = Depends(get_db)):
    """HTMX picker used on the contact form."""
    q = q.strip()
    rows = []
    if len(q) >= 2:
        like = f"%{q}%"
        query = db.query(Account).options(joinedload(Account.contacts)).filter(Account.name.ilike(like))
        if kind in ("company", "household"):
            query = query.filter(Account.kind == kind)
        rows = query.order_by(Account.name).limit(8).all()
    return templates.TemplateResponse(request, "partials/account_picker_results.html", {"user": user, "rows": rows, "q": q})


@router.post("/new", name="account_create")
def create_account(request: Request, name: str = Form(...), kind: str = Form("company"), from_contact: int | None = Form(None),
                   user: User = Depends(require_role(*EDIT_ROLES)), db: Session = Depends(get_db)):
    kind = "household" if kind == "household" else "company"
    a = Account(name=name.strip(), kind=kind, owner_id=user.id)
    db.add(a)
    db.flush()
    if from_contact:
        c = db.get(Contact, from_contact)
        if c:
            c.account_id = a.id
            a.primary_contact_id = c.id
            if kind == "household":
                a.address1, a.address2, a.city, a.state, a.postal_code = c.address1, c.address2, c.city, c.state, c.postal_code
            log_activity(db, kind="system", contact_id=c.id, user=user, subject=f"Added to {a.name}")
    db.commit()
    return RedirectResponse(request.url_for("account", account_id=a.id), status_code=303)


@router.get("/{account_id}", name="account")
def account_detail(request: Request, account_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    a = db.get(Account, account_id)
    if not a:
        raise HTTPException(404)
    cids = [c.id for c in a.contacts]
    deals = (db.query(Deal).options(joinedload(Deal.pipeline), joinedload(Deal.stage), joinedload(Deal.contact), joinedload(Deal.owner))
             .filter(or_(Deal.account_id == a.id, Deal.contact_id.in_(cids or [0]))).order_by(Deal.opened_at.desc()).all())
    orders = (db.query(Order).options(joinedload(Order.contact)).filter(Order.contact_id.in_(cids or [0]))
              .order_by(Order.placed_at.desc().nullslast()).limit(50).all())
    activities = (db.query(Activity).options(joinedload(Activity.user), joinedload(Activity.contact), joinedload(Activity.deal))
                  .filter(Activity.contact_id.in_(cids or [0])).order_by(Activity.occurred_at.desc()).limit(60).all())
    users = db.query(User).filter(User.active.is_(True)).order_by(User.display_name).all()
    return templates.TemplateResponse(request, "account.html", {
        "user": user, "a": a, "deals": deals, "orders": orders, "activities": activities, "users": users,
        "account_files": db.query(File).filter(File.account_id == a.id).order_by(File.created_at.desc()).all(),
        "can_edit": user.has_role("sales", "marketing", "ops")})


@router.post("/{account_id}", name="account_update")
async def account_update(request: Request, account_id: int, user: User = Depends(require_role(*EDIT_ROLES)),
                         db: Session = Depends(get_db)):
    a = db.get(Account, account_id)
    if not a:
        raise HTTPException(404)
    f = await request.form()
    a.name = (f.get("name") or a.name).strip()
    a.kind = "household" if f.get("kind") == "household" else "company"
    a.owner_id = int(f["owner_id"]) if (f.get("owner_id") or "").isdigit() else None
    pc = f.get("primary_contact_id")
    a.primary_contact_id = int(pc) if pc and pc.isdigit() and int(pc) in [c.id for c in a.contacts] else a.primary_contact_id
    for fld in ("website", "industry", "business_type", "employee_count", "payment_terms", "billing_address", "description",
                "address1", "address2", "city", "state", "postal_code", "notes"):
        setattr(a, fld, (f.get(fld) or "").strip() or None)
    a.phone = norm_phone(f.get("phone"))
    a.email = norm_email(f.get("email"))
    a.billing_email = norm_email(f.get("billing_email"))
    a.resale_certificate = f.get("resale_certificate") == "true"
    db.commit()
    return RedirectResponse(request.url_for("account", account_id=a.id), status_code=303)


@router.post("/{account_id}/note", name="account_note")
def account_note(request: Request, account_id: int, body: str = Form(...), kind: str = Form("note"),
                 user: User = Depends(require_role(*EDIT_ROLES)), db: Session = Depends(get_db)):
    a = db.get(Account, account_id)
    if not a:
        raise HTTPException(404)
    pc = a.primary_contact
    a_ = log_activity(db, kind=kind if kind in ("note", "call", "meeting", "email") else "note",
                      contact_id=pc.id if pc else None, user=user, body=body.strip(), subject=f"{a.name}")
    if pc:
        pc.last_touch_at = utcnow()
    db.commit()
    db.refresh(a_)
    return templates.TemplateResponse(request, "partials/timeline_item.html", {"user": user, "kind": "activity", "item": a_})


@router.post("/{account_id}/members", name="account_add_member")
def account_add_member(request: Request, account_id: int, contact_id: int = Form(...), make_primary: bool = Form(False),
                       user: User = Depends(require_role(*EDIT_ROLES)), db: Session = Depends(get_db)):
    a = db.get(Account, account_id)
    c = db.get(Contact, contact_id)
    if not a or not c:
        raise HTTPException(404)
    c.account_id = a.id
    if make_primary or not a.primary_contact_id:
        a.primary_contact_id = c.id
    if a.kind == "household" and a.name.endswith("household"):
        a.name = household_name(a.contacts)
    log_activity(db, kind="system", contact_id=c.id, user=user, subject=f"Added to {a.name}")
    db.commit()
    return RedirectResponse(request.url_for("account", account_id=a.id), status_code=303)


@router.post("/{account_id}/members/{contact_id}/remove", name="account_remove_member")
def account_remove_member(request: Request, account_id: int, contact_id: int,
                          user: User = Depends(require_role(*EDIT_ROLES)), db: Session = Depends(get_db)):
    a = db.get(Account, account_id)
    c = db.get(Contact, contact_id)
    if not a or not c or c.account_id != a.id:
        raise HTTPException(404)
    c.account_id = None
    if a.primary_contact_id == c.id:
        a.primary_contact_id = None
    log_activity(db, kind="system", contact_id=c.id, user=user, subject=f"Removed from {a.name}")
    db.commit()
    return RedirectResponse(request.url_for("account", account_id=a.id), status_code=303)


# ---- person-to-person relationships (lives here to keep contacts.py lean) ----

@router.post("/relationships/{contact_id}", name="relationship_add")
def relationship_add(request: Request, contact_id: int, other_id: int = Form(...), label: str = Form(...),
                     link_household: bool = Form(False), user: User = Depends(require_role(*EDIT_ROLES)),
                     db: Session = Depends(get_db)):
    c, o = db.get(Contact, contact_id), db.get(Contact, other_id)
    if not c or not o or c.id == o.id or label not in RELATIONSHIP_LABELS:
        raise HTTPException(400, "Pick a person and a relationship.")
    exists = db.query(ContactRelationship).filter(
        or_((ContactRelationship.contact_id == c.id) & (ContactRelationship.other_id == o.id),
            (ContactRelationship.contact_id == o.id) & (ContactRelationship.other_id == c.id)),
        ContactRelationship.label == label).first()
    if not exists:
        db.add(ContactRelationship(contact_id=c.id, other_id=o.id, label=label))
    # spouse/partner → same household, created if needed
    if label in ("spouse", "partner") or link_household:
        acct = None
        for x in (c, o):
            if x.account and x.account.kind == "household":
                acct = x.account
                break
        if acct is None:
            acct = Account(name=household_name([c, o]), kind="household", owner_id=c.owner_id or user.id,
                           address1=c.address1 or o.address1, city=c.city or o.city, state=c.state or o.state,
                           postal_code=c.postal_code or o.postal_code, primary_contact_id=c.id)
            db.add(acct)
            db.flush()
        for x in (c, o):
            if x.account_id != acct.id and (x.account is None or x.account.kind == "household"):
                x.account_id = acct.id
        if acct.name.endswith("household"):
            acct.name = household_name(acct.contacts + [x for x in (c, o) if x not in acct.contacts])
    log_activity(db, kind="system", contact_id=c.id, user=user,
                 subject=f"Linked: {RELATIONSHIP_LABELS[label].lower()} {o.full_name}")
    db.commit()
    return RedirectResponse(request.url_for("contact", contact_id=c.id), status_code=303)


@router.post("/relationships/{contact_id}/{rel_id}/remove", name="relationship_remove")
def relationship_remove(request: Request, contact_id: int, rel_id: int,
                        user: User = Depends(require_role(*EDIT_ROLES)), db: Session = Depends(get_db)):
    r = db.get(ContactRelationship, rel_id)
    if r and contact_id in (r.contact_id, r.other_id):
        db.delete(r)
        db.commit()
    return RedirectResponse(request.url_for("contact", contact_id=contact_id), status_code=303)


@router.get("/contacts/search", name="contact_search_json")
def contact_search(request: Request, q: str = "", exclude: int | None = None, user: User = Depends(current_user),
                   db: Session = Depends(get_db)):
    """HTMX picker for relationship / member selection."""
    q = q.strip()
    rows = []
    if len(q) >= 2:
        like = f"%{q}%"
        query = db.query(Contact).filter(or_(Contact.first_name.ilike(like), Contact.last_name.ilike(like),
                                             (Contact.first_name + " " + Contact.last_name).ilike(like), Contact.email.ilike(like)))
        if exclude:
            query = query.filter(Contact.id != exclude)
        rows = query.order_by(Contact.last_name, Contact.first_name).limit(8).all()
    return templates.TemplateResponse(request, "partials/contact_picker_results.html", {"user": user, "rows": rows, "q": q})
