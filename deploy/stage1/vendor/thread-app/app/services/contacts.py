"""Contact normalization and find-or-create matching by email / phone."""
from __future__ import annotations

import re

from sqlalchemy import or_
from sqlalchemy.orm import Session

from ..models import Contact, utcnow


def norm_email(s: str | None) -> str | None:
    s = (s or "").strip().lower()
    return s if "@" in s else None


def norm_phone(s: str | None) -> str | None:
    d = re.sub(r"\D", "", s or "")
    if len(d) == 11 and d.startswith("1"):
        d = d[1:]
    return d if len(d) >= 7 else None


def fmt_phone(d: str | None) -> str:
    if not d:
        return ""
    if len(d) == 10:
        return f"({d[:3]}) {d[3:6]}-{d[6:]}"
    return d


def find_contact(db: Session, email: str | None, phone: str | None) -> Contact | None:
    email = norm_email(email)
    phone = norm_phone(phone)
    conds = []
    if email:
        conds += [Contact.email == email, Contact.email_alt == email]
    if phone:
        conds += [Contact.phone == phone, Contact.phone_alt == phone]
    if not conds:
        return None
    return db.query(Contact).filter(or_(*conds)).order_by(Contact.id).first()


def find_or_create_contact(db: Session, *, first_name: str = "", last_name: str = "", email: str | None = None,
                           phone: str | None = None, source: str | None = None, **extra) -> tuple[Contact, bool]:
    """Returns (contact, created). Fills blanks on an existing contact but never overwrites."""
    email = norm_email(email)
    phone = norm_phone(phone)
    c = find_contact(db, email, phone)
    created = False
    if c is None:
        if not (email or phone or (first_name and last_name)):
            raise ValueError("Not enough to identify a contact")
        c = Contact(first_name=first_name.strip(), last_name=last_name.strip(), email=email, phone=phone,
                    source=source)
        db.add(c)
        db.flush()
        created = True
    else:
        if not c.first_name and first_name:
            c.first_name = first_name.strip()
        if not c.last_name and last_name:
            c.last_name = last_name.strip()
        if email and not c.email:
            c.email = email
        elif email and c.email != email and not c.email_alt:
            c.email_alt = email
        if phone and not c.phone:
            c.phone = phone
        elif phone and c.phone != phone and not c.phone_alt:
            c.phone_alt = phone
    for k, v in extra.items():
        if v not in (None, "") and getattr(c, k, None) in (None, "", False):
            setattr(c, k, v)
    c.last_touch_at = utcnow()
    return c, created
