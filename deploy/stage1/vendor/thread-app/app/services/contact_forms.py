"""Shared handling of the contact edit/create form: phones, owners, spend, type, business account."""
from __future__ import annotations

from sqlalchemy.orm import Session
from starlette.datastructures import FormData

from ..models import CONTACT_TYPES, PHONE_LABELS, Account, Contact, ContactPhone
from .contacts import norm_email, norm_phone


def _money(s: str | None) -> float | None:
    s = (s or "").replace("$", "").replace(",", "").strip()
    try:
        return float(s) if s else None
    except ValueError:
        return None


def apply_phones(db: Session, c: Contact, form: FormData) -> None:
    """Fields: phone_number[], phone_label[], phone_primary (index of the primary row)."""
    numbers = form.getlist("phone_number")
    labels = form.getlist("phone_label")
    primary_idx = form.get("phone_primary")
    rows: list[tuple[str, str]] = []
    for i, raw in enumerate(numbers):
        n = norm_phone(raw)
        if not n:
            continue
        label = labels[i] if i < len(labels) and labels[i] in PHONE_LABELS else "Mobile"
        rows.append((n, label))
    # de-dupe by number, keep first label
    seen, uniq = set(), []
    for n, l in rows:
        if n not in seen:
            seen.add(n)
            uniq.append((n, l))
    existing = {ph.number: ph for ph in c.phones}
    keep = set()
    prim_number = None
    try:
        pi = int(primary_idx) if primary_idx not in (None, "") else 0
    except ValueError:
        pi = 0
    for idx, (n, l) in enumerate(uniq):
        ph = existing.get(n) or ContactPhone(contact_id=c.id, number=n)
        ph.label = l
        ph.is_primary = False
        if ph not in c.phones:
            c.phones.append(ph)
        keep.add(n)
        if idx == pi:
            prim_number = n
    for ph in list(c.phones):
        if ph.number not in keep:
            c.phones.remove(ph)
    if c.phones:
        if prim_number is None:
            prim_number = c.phones[0].number
        for ph in c.phones:
            ph.is_primary = ph.number == prim_number
    # denormalized columns used for matching/search
    c.phone = prim_number
    others = [ph.number for ph in c.phones if ph.number != prim_number]
    c.phone_alt = others[0] if others else None


def apply_profile(db: Session, c: Contact, form: FormData) -> None:
    c.first_name = (form.get("first_name") or "").strip()
    c.last_name = (form.get("last_name") or "").strip()
    c.title = (form.get("title") or "").strip() or None
    c.email = norm_email(form.get("email"))
    c.email_alt = norm_email(form.get("email_alt"))
    c.email_consent = {"yes": True, "no": False}.get(form.get("email_consent") or "")
    for f in ("address1", "address2", "city", "state", "postal_code", "source", "notes"):
        setattr(c, f, (form.get(f) or "").strip() or None)
    c.tags = [t.strip() for t in (form.get("tags") or "").split(",") if t.strip()]
    c.owner_id = int(form.get("owner_id")) if (form.get("owner_id") or "").isdigit() else None
    c.owner2_id = int(form.get("owner2_id")) if (form.get("owner2_id") or "").isdigit() else None
    if c.owner2_id == c.owner_id:
        c.owner2_id = None
    ct = form.get("contact_type") or None
    c.contact_type = ct if ct in CONTACT_TYPES else None
    c.contact_type_other = (form.get("contact_type_other") or "").strip() or None if ct == "other" else None
    c.spend_retail = _money(form.get("spend_retail"))
    c.spend_hospitality = _money(form.get("spend_hospitality"))
    c.record_kind = "business" if form.get("record_kind") == "business" else "personal"


def apply_account_link(db: Session, c: Contact, form: FormData) -> None:
    """'Belongs to' picker: an existing account id, a new name to create, or nothing (unlink)."""
    kind = "company" if c.record_kind == "business" else "household"
    acct_id = (form.get("account_id") or "").strip()
    new_name = (form.get("account_new_name") or "").strip()
    if acct_id.isdigit():
        a = db.get(Account, int(acct_id))
        if a:
            c.account = a
            c.account_id = a.id
            if not a.primary_contact_id:
                a.primary_contact_id = c.id
            return
    if new_name:
        a = db.query(Account).filter(Account.kind == kind, Account.name.ilike(new_name)).first()
        if not a:
            a = Account(name=new_name if kind == "company" or "household" in new_name.lower() else f"{new_name} household",
                        kind=kind, owner_id=c.owner_id, primary_contact_id=c.id)
            if kind == "household":
                a.address1, a.city, a.state, a.postal_code = c.address1, c.city, c.state, c.postal_code
            db.add(a)
            db.flush()
        c.account = a
        c.account_id = a.id
        return
    # picker empty → keep a household link only if the kind still matches; business with no firm unlinks
    if "account_id" in form and not acct_id and not new_name:
        c.account = None
        c.account_id = None


def apply_business(db: Session, c: Contact, form: FormData) -> None:
    """Business contacts get (or update) a company Account carrying the business details."""
    if c.record_kind != "business":
        return
    name = (form.get("biz_name") or "").strip()
    acct = c.account if (c.account and c.account.kind == "company") else None
    if acct is None and not name:
        return
    if acct is None:
        acct = db.query(Account).filter(Account.kind == "company", Account.name.ilike(name)).first() if name else None
    if acct is None:
        acct = Account(name=name, kind="company", owner_id=c.owner_id, primary_contact_id=c.id)
        db.add(acct)
        db.flush()
    if name:
        acct.name = name
    acct.website = (form.get("biz_website") or "").strip() or None
    acct.phone = norm_phone(form.get("biz_phone"))
    acct.email = norm_email(form.get("biz_email"))
    acct.industry = (form.get("biz_industry") or "").strip() or None
    acct.business_type = (form.get("biz_type") or "").strip() or None
    acct.employee_count = (form.get("biz_employees") or "").strip() or None
    acct.resale_certificate = form.get("biz_resale") == "true"
    acct.payment_terms = (form.get("biz_terms") or "").strip() or None
    acct.billing_email = norm_email(form.get("biz_billing_email"))
    acct.billing_address = (form.get("biz_billing_address") or "").strip() or None
    acct.address1 = (form.get("biz_address1") or "").strip() or None
    acct.city = (form.get("biz_city") or "").strip() or None
    acct.state = (form.get("biz_state") or "").strip() or None
    acct.postal_code = (form.get("biz_postal_code") or "").strip() or None
    acct.description = (form.get("biz_description") or "").strip() or None
    c.account_id = acct.id
